/**
 * MySQL helpers using Hyperdrive.
 * Uses mysql2 with connection.query() (not prepared statements).
 */

import { createConnection, type Connection, type RowDataPacket } from "mysql2/promise";

interface ContactRow extends RowDataPacket {
  SHOPIFY_ID: string;
  FIREBASE_ID: string | null;
}

export interface HyperdriveEnv {
  host: string;
  user: string;
  password: string;
  database: string;
  port: number;
}

/**
 * Creates a MySQL connection via Hyperdrive.
 * Caller must close the connection in a finally block.
 */
export async function createHyperdriveConnection(
  hyperdrive: HyperdriveEnv
): Promise<Connection> {
  return createConnection({
    host: hyperdrive.host,
    user: hyperdrive.user,
    password: hyperdrive.password,
    database: hyperdrive.database,
    port: hyperdrive.port,
    disableEval: true,
  });
}

/**
 * Fetches SHOPIFY_ID -> FIREBASE_ID mappings from MySQL.
 * Uses query() with dynamic placeholders (not prepared statements).
 *
 * @param connection - Active MySQL connection
 * @param shopifyIds - Array of Shopify customer IDs to look up
 * @returns Map of SHOPIFY_ID -> FIREBASE_ID (only non-null/non-empty values)
 */
export async function fetchFirebaseMappings(
  connection: Connection,
  shopifyIds: string[]
): Promise<Map<string, string>> {
  const mappings = new Map<string, string>();

  if (shopifyIds.length === 0) {
    return mappings;
  }

  // Build dynamic placeholders for IN clause
  const placeholders = shopifyIds.map(() => "?").join(",");
  const sql = `
    SELECT SHOPIFY_ID, FIREBASE_ID
    FROM BADM_CONTACTS_T
    WHERE SHOPIFY_ID IN (${placeholders})
  `;

  // Use query() not execute() - Hyperdrive doesn't support prepared statements
  const [rows] = await connection.query<ContactRow[]>(sql, shopifyIds);

  for (const row of rows) {
    // Only include non-null/non-empty firebase IDs
    if (row.FIREBASE_ID && row.FIREBASE_ID.trim() !== "") {
      mappings.set(row.SHOPIFY_ID, row.FIREBASE_ID);
    }
  }

  return mappings;
}

/**
 * Batches an array into chunks of specified size.
 */
export function batchArray<T>(array: T[], batchSize: number): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < array.length; i += batchSize) {
    batches.push(array.slice(i, i + batchSize));
  }
  return batches;
}
