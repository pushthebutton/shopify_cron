/**
 * D1 database helpers for starter_populations and reconcile_cursors.
 */

export interface StarterPopulationRow {
  shopDomain: string;
  shopifyOrderId: string;
  shopifyCustomerId: string | null;
  createdAt: string;
  updatedAt: string;
  species: string;
}

export interface FirebaseMapping {
  shopifyCustomerId: string;
  firebaseUserId: string;
}

/**
 * Gets the last processed cursor for a shop.
 * Returns null if no cursor exists.
 */
export async function getCursor(
  db: D1Database,
  shopDomain: string
): Promise<string | null> {
  const result = await db
    .prepare("SELECT last_processed_at FROM reconcile_cursors WHERE shop_domain = ?")
    .bind(shopDomain)
    .first<{ last_processed_at: string }>();

  return result?.last_processed_at ?? null;
}

/**
 * Sets the cursor for a shop (upsert).
 */
export async function setCursor(
  db: D1Database,
  shopDomain: string,
  lastProcessedAt: string
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO reconcile_cursors (shop_domain, last_processed_at)
       VALUES (?, ?)
       ON CONFLICT(shop_domain) DO UPDATE SET last_processed_at = excluded.last_processed_at`
    )
    .bind(shopDomain, lastProcessedAt)
    .run();
}

/**
 * Upserts a starter population row.
 *
 * IMPORTANT: This is non-destructive:
 * - On conflict, only updates: updated_at, shopify_customer_id (if currently null)
 * - Never overwrites: species, created_at, firebase_user_id, received_at, active_at
 */
export async function upsertStarterPopulation(
  db: D1Database,
  row: StarterPopulationRow
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO starter_populations (
         shop_domain,
         shopify_order_id,
         shopify_customer_id,
         created_at,
         updated_at,
         species
       ) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(shop_domain, shopify_order_id) DO UPDATE SET
         updated_at = excluded.updated_at,
         shopify_customer_id = COALESCE(starter_populations.shopify_customer_id, excluded.shopify_customer_id)`
    )
    .bind(
      row.shopDomain,
      row.shopifyOrderId,
      row.shopifyCustomerId,
      row.createdAt,
      row.updatedAt,
      row.species
    )
    .run();
}

/**
 * Lists distinct shopify_customer_ids that need firebase_user_id backfill.
 * Returns IDs where firebase_user_id IS NULL AND shopify_customer_id IS NOT NULL.
 */
export async function listUnmappedShopifyCustomerIds(
  db: D1Database,
  shopDomain: string,
  limit: number = 500
): Promise<string[]> {
  const results = await db
    .prepare(
      `SELECT DISTINCT shopify_customer_id
       FROM starter_populations
       WHERE shop_domain = ?
         AND firebase_user_id IS NULL
         AND shopify_customer_id IS NOT NULL
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .bind(shopDomain, limit)
    .all<{ shopify_customer_id: string }>();

  return results.results.map((r) => r.shopify_customer_id);
}

/**
 * Applies firebase_user_id mappings to D1 rows.
 * Only updates rows where firebase_user_id IS NULL.
 * Does NOT touch received_at, active_at, species, or created_at.
 */
export async function applyFirebaseMappings(
  db: D1Database,
  shopDomain: string,
  mappings: FirebaseMapping[]
): Promise<number> {
  if (mappings.length === 0) return 0;

  let updatedCount = 0;

  // Process in batches to avoid overwhelming D1
  const batchSize = 50;
  for (let i = 0; i < mappings.length; i += batchSize) {
    const batch = mappings.slice(i, i + batchSize);
    const statements = batch.map((mapping) =>
      db
        .prepare(
          `UPDATE starter_populations
           SET firebase_user_id = ?
           WHERE shop_domain = ?
             AND shopify_customer_id = ?
             AND firebase_user_id IS NULL`
        )
        .bind(mapping.firebaseUserId, shopDomain, mapping.shopifyCustomerId)
    );

    const results = await db.batch(statements);
    for (const result of results) {
      updatedCount += result.meta.changes ?? 0;
    }
  }

  return updatedCount;
}
