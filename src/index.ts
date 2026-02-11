/**
 * Cloudflare Worker: Shopify Starter Populations Cron
 *
 * Cron A (0 * * * *): Scans Shopify orders -> upserts to D1
 * Cron B (15 * * * *): Backfills firebase_user_id from MySQL via Hyperdrive
 */

import {
  fetchAllOrdersSince,
  extractIdFromGid,
  extractCustomerId,
  getAccessToken,
  type ShopifyOrder,
} from "./shopify";
import { matchFirstSpecies } from "./species";
import {
  getCursor,
  setCursor,
  upsertStarterPopulation,
  listUnmappedShopifyCustomerIds,
  applyFirebaseMappings,
  type FirebaseMapping,
} from "./db";
import {
  createHyperdriveConnection,
  fetchFirebaseMappings,
  batchArray,
  type HyperdriveEnv,
} from "./mysql";

// Environment bindings
interface Env {
  DB: D1Database;
  HYPERDRIVE: HyperdriveEnv;
  SHOP_CH_DOMAIN?: string;
  SHOP_CH_CLIENT_ID?: string;
  SHOP_CH_CLIENT_SECRET?: string;
  SHOP_DE_DOMAIN?: string;
  SHOP_DE_CLIENT_ID?: string;
  SHOP_DE_CLIENT_SECRET?: string;
  SHOPIFY_API_VERSION?: string;
}

interface ShopConfig {
  shopDomain: string;
  clientId: string;
  clientSecret: string;
}

// Cron expressions
const CRON_A_SHOPIFY_SYNC = "0 * * * *";
const CRON_B_FIREBASE_BACKFILL = "15 * * * *";

// Constants
const DEFAULT_API_VERSION = "2025-01";
const CURSOR_OVERLAP_MINUTES = 10;
const DEFAULT_LOOKBACK_DAYS = 30;
const MAX_PAGES_PER_SHOP = 20; // ~1000 orders; keeps subrequests within Bundled 50-limit
const MYSQL_BATCH_SIZE = 100;
const BACKFILL_LIMIT = 500;

/**
 * Extracts configured shops from environment.
 * Skips shops with missing domain or credentials.
 */
function getShops(env: Env): ShopConfig[] {
  const shops: ShopConfig[] = [];

  if (env.SHOP_CH_DOMAIN && env.SHOP_CH_CLIENT_ID && env.SHOP_CH_CLIENT_SECRET) {
    shops.push({
      shopDomain: env.SHOP_CH_DOMAIN,
      clientId: env.SHOP_CH_CLIENT_ID,
      clientSecret: env.SHOP_CH_CLIENT_SECRET,
    });
  }

  if (env.SHOP_DE_DOMAIN && env.SHOP_DE_CLIENT_ID && env.SHOP_DE_CLIENT_SECRET) {
    shops.push({
      shopDomain: env.SHOP_DE_DOMAIN,
      clientId: env.SHOP_DE_CLIENT_ID,
      clientSecret: env.SHOP_DE_CLIENT_SECRET,
    });
  }

  return shops;
}

/**
 * Subtracts minutes from an ISO datetime string.
 */
function subtractMinutes(isoDate: string, minutes: number): string {
  const date = new Date(isoDate);
  date.setMinutes(date.getMinutes() - minutes);
  return date.toISOString();
}

/**
 * Subtracts days from current time and returns ISO string.
 */
function daysAgo(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString();
}

/**
 * Cron A: Shopify -> D1
 * Scans orders updated since cursor, finds starter population SKUs, upserts to D1.
 */
async function runCronA(env: Env): Promise<void> {
  const shops = getShops(env);
  const apiVersion = env.SHOPIFY_API_VERSION ?? DEFAULT_API_VERSION;

  console.log(`[Cron A] Starting Shopify sync for ${shops.length} shop(s)`);

  for (const shop of shops) {
    try {
      await syncShopOrders(env.DB, shop, apiVersion);
    } catch (error) {
      console.error(`[Cron A] Error syncing shop ${shop.shopDomain}:`, error);
    }
  }

  console.log("[Cron A] Completed");
}

/**
 * Syncs orders for a single shop.
 */
async function syncShopOrders(
  db: D1Database,
  shop: ShopConfig,
  apiVersion: string
): Promise<void> {
  const { shopDomain, clientId, clientSecret } = shop;

  // Fetch access token using client credentials
  const token = await getAccessToken(shopDomain, clientId, clientSecret);

  // Load cursor or default to 30 days ago
  let cursor = await getCursor(db, shopDomain);
  if (!cursor) {
    cursor = daysAgo(DEFAULT_LOOKBACK_DAYS);
    console.log(`[Cron A] No cursor for ${shopDomain}, starting from ${cursor}`);
  }

  // Apply overlap to catch any orders updated during previous run
  const scanFrom = subtractMinutes(cursor, CURSOR_OVERLAP_MINUTES);
  console.log(`[Cron A] ${shopDomain}: Scanning orders updated since ${scanFrom}`);

  let ordersProcessed = 0;
  let starterPopsFound = 0;
  let maxUpdatedAt = cursor;

  // Iterate through all orders
  for await (const order of fetchAllOrdersSince(shopDomain, token, apiVersion, scanFrom, MAX_PAGES_PER_SHOP)) {
    ordersProcessed++;

    // Track max updatedAt
    if (order.updatedAt > maxUpdatedAt) {
      maxUpdatedAt = order.updatedAt;
    }

    // Check for starter population SKUs
    const species = matchFirstSpecies(order.lineItems.nodes);
    if (!species) {
      continue;
    }

    starterPopsFound++;

    // Extract IDs
    const shopifyOrderId = extractIdFromGid(order.id);
    const shopifyCustomerId = extractCustomerId(order.customer);

    // Upsert to D1
    await upsertStarterPopulation(db, {
      shopDomain,
      shopifyOrderId,
      shopifyCustomerId,
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
      species,
    });
  }

  // Advance cursor to max updatedAt seen
  if (maxUpdatedAt > cursor) {
    await setCursor(db, shopDomain, maxUpdatedAt);
    console.log(`[Cron A] ${shopDomain}: Advanced cursor to ${maxUpdatedAt}`);
  }

  console.log(
    `[Cron A] ${shopDomain}: Processed ${ordersProcessed} orders, found ${starterPopsFound} starter populations`
  );
}

/**
 * Cron B: D1 -> MySQL -> D1
 * Backfills firebase_user_id by querying MySQL for shopify_customer_id mappings.
 */
async function runCronB(env: Env): Promise<void> {
  const shops = getShops(env);

  console.log(`[Cron B] Starting Firebase backfill for ${shops.length} shop(s)`);

  let connection;
  try {
    connection = await createHyperdriveConnection(env.HYPERDRIVE);

    for (const shop of shops) {
      try {
        await backfillFirebaseIds(env.DB, connection, shop.shopDomain);
      } catch (error) {
        console.error(`[Cron B] Error backfilling shop ${shop.shopDomain}:`, error);
      }
    }
  } finally {
    if (connection) {
      await connection.end();
    }
  }

  console.log("[Cron B] Completed");
}

/**
 * Backfills firebase_user_id for a single shop.
 */
async function backfillFirebaseIds(
  db: D1Database,
  connection: Awaited<ReturnType<typeof createHyperdriveConnection>>,
  shopDomain: string
): Promise<void> {
  // Get customer IDs needing backfill
  const customerIds = await listUnmappedShopifyCustomerIds(db, shopDomain, BACKFILL_LIMIT);

  if (customerIds.length === 0) {
    console.log(`[Cron B] ${shopDomain}: No customer IDs need backfill`);
    return;
  }

  console.log(`[Cron B] ${shopDomain}: Found ${customerIds.length} customer IDs to backfill`);

  // Query MySQL in batches
  const allMappings: FirebaseMapping[] = [];
  const batches = batchArray(customerIds, MYSQL_BATCH_SIZE);

  for (const batch of batches) {
    const mappings = await fetchFirebaseMappings(connection, batch);

    for (const [shopifyId, firebaseId] of mappings) {
      allMappings.push({
        shopifyCustomerId: shopifyId,
        firebaseUserId: firebaseId,
      });
    }
  }

  if (allMappings.length === 0) {
    console.log(`[Cron B] ${shopDomain}: No Firebase mappings found in MySQL`);
    return;
  }

  // Apply mappings to D1
  const updatedCount = await applyFirebaseMappings(db, shopDomain, allMappings);

  console.log(
    `[Cron B] ${shopDomain}: Resolved ${allMappings.length} mappings, updated ${updatedCount} D1 rows`
  );
}

/**
 * Scheduled handler - dispatches to Cron A or Cron B based on trigger.
 */
export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/trigger/sync") {
      await runCronA(env);
      return new Response("Cron A (Shopify sync) completed", { status: 200 });
    }

    if (url.pathname === "/trigger/backfill") {
      await runCronB(env);
      return new Response("Cron B (Firebase backfill) completed", { status: 200 });
    }

    return new Response("Not found", { status: 404 });
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    const cron = controller.cron;

    console.log(`[Scheduled] Triggered by cron: ${cron}`);

    if (cron === CRON_A_SHOPIFY_SYNC) {
      await runCronA(env);
    } else if (cron === CRON_B_FIREBASE_BACKFILL) {
      await runCronB(env);
    } else {
      console.warn(`[Scheduled] Unknown cron expression: ${cron}`);
    }
  },
};
