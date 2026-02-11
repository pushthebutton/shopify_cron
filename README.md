# Shopify Starter Populations Cron Worker

A Cloudflare Worker that syncs Shopify orders containing starter population SKUs to a D1 database, then backfills Firebase user IDs from MySQL via Hyperdrive.

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                     Cloudflare Worker                           │
├─────────────────────────────────────────────────────────────────┤
│  Cron A (0 * * * *)        │  Cron B (15 * * * *)              │
│  Shopify GraphQL → D1      │  D1 → MySQL (Hyperdrive) → D1     │
└─────────────────────────────────────────────────────────────────┘
         │                              │
         ▼                              ▼
   ┌──────────┐                  ┌──────────────┐
   │ Shopify  │                  │    MySQL     │
   │ Admin    │                  │ (Hyperdrive) │
   │ GraphQL  │                  └──────────────┘
   └──────────┘                         │
         │                              │
         └──────────┬───────────────────┘
                    ▼
              ┌──────────┐
              │    D1    │
              │ Database │
              └──────────┘
```

## Cron Jobs

### Cron A: Shopify → D1 (runs hourly at :00)

1. Loads the last processed cursor for each shop
2. If no cursor exists, defaults to 30 days ago
3. Applies a 10-minute overlap to catch edge cases
4. Queries Shopify GraphQL for orders with `updated_at >= scan_from`
5. For each order containing a starter population SKU:
   - Extracts order ID, customer ID, timestamps, and species
   - Upserts into `starter_populations` table
6. Advances cursor to the maximum `updatedAt` seen

### Cron B: D1 → MySQL → D1 (runs hourly at :15)

1. Queries D1 for rows where `firebase_user_id IS NULL` and `shopify_customer_id IS NOT NULL` (newest first, capped at 500)
2. Batches customer IDs (100 per query)
3. Queries MySQL `BADM_CONTACTS_T` table for `SHOPIFY_ID → FIREBASE_ID` mappings
4. Updates D1 rows with resolved Firebase user IDs

## Cursor Logic

The cursor tracks progress using the `reconcile_cursors` table:

```sql
shop_domain TEXT PRIMARY KEY
last_processed_at TEXT NOT NULL  -- ISO datetime
```

- **Initial run**: Scans orders from 30 days ago
- **Subsequent runs**: Scans from `last_processed_at - 10 minutes`
- **After success**: Advances cursor to `max(updatedAt)` seen

The 10-minute overlap ensures orders updated near the boundary aren't missed.

## Species SKU Mapping

Defined in `src/species.ts`:

| SKU | Species |
|-----|---------|
| `startpop_oc` | osmia cornuta |
| `startpop_ob` | osmia bicornis |

Only orders containing these SKUs are stored. All other SKUs are ignored.

### Adding a New SKU Mapping

Edit `src/species.ts`:

```typescript
const SKU_TO_SPECIES: Record<string, string> = {
  startpop_oc: "osmia cornuta",
  startpop_ob: "osmia bicornis",
  // Add new mapping:
  startpop_new: "new species name",
};
```

## MySQL Query Batching & Hyperdrive Constraints

**Hyperdrive does not support prepared statements for MySQL.** The worker uses `connection.query()` instead of `connection.execute()`:

```typescript
// Correct - uses query()
const [rows] = await connection.query(sql, shopifyIds);

// Wrong - prepared statements don't work with Hyperdrive
const [rows] = await connection.execute(sql, shopifyIds);
```

Customer IDs are batched into groups of 100 for the MySQL IN clause:

```sql
SELECT SHOPIFY_ID, FIREBASE_ID
FROM BADM_CONTACTS_T
WHERE SHOPIFY_ID IN (?, ?, ?, ...)
```

## Setup

### 1. Create D1 Database

```bash
wrangler d1 create starter-populations-db
```

Update `wrangler.jsonc` with the database ID.

### 2. Run Migrations

```bash
wrangler d1 migrations apply starter-populations-db
```

### 3. Create Hyperdrive Config

```bash
wrangler hyperdrive create my-hyperdrive \
  --connection-string="mysql://user:password@host:port/database"
```

Update `wrangler.jsonc` with the Hyperdrive ID.

### 4. Set Secrets

```bash
wrangler secret put SHOP_CH_DOMAIN
wrangler secret put SHOP_CH_CLIENT_ID
wrangler secret put SHOP_CH_CLIENT_SECRET
wrangler secret put SHOP_DE_DOMAIN         # optional
wrangler secret put SHOP_DE_CLIENT_ID      # optional
wrangler secret put SHOP_DE_CLIENT_SECRET  # optional
```

### 5. Deploy

```bash
wrangler deploy
```

## Configuration

### Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `SHOP_CH_DOMAIN` | Yes | First shop domain (e.g., `my-shop.myshopify.com`) |
| `SHOP_CH_CLIENT_ID` | Yes | Shopify app client ID for shop CH |
| `SHOP_CH_CLIENT_SECRET` | Yes | Shopify app client secret for shop CH |
| `SHOP_DE_DOMAIN` | No | Second shop domain |
| `SHOP_DE_CLIENT_ID` | No | Shopify app client ID for shop DE |
| `SHOP_DE_CLIENT_SECRET` | No | Shopify app client secret for shop DE |
| `SHOPIFY_API_VERSION` | No | API version (default: `2025-01`) |

### Bindings

| Binding | Type | Description |
|---------|------|-------------|
| `DB` | D1 | D1 database for `starter_populations` |
| `HYPERDRIVE` | Hyperdrive | MySQL connection pool |

## D1 Schema

### starter_populations

| Column | Type | Description |
|--------|------|-------------|
| `id` | INTEGER | Auto-increment primary key |
| `shop_domain` | TEXT | Shopify store domain |
| `shopify_order_id` | TEXT | Numeric order ID |
| `shopify_customer_id` | TEXT | Customer ID (nullable for guests) |
| `firebase_user_id` | TEXT | Firebase UID (backfilled by Cron B) |
| `created_at` | TEXT | Order creation time |
| `species` | TEXT | Bee species from SKU |
| `received_at` | TEXT | Set by external service |
| `active_at` | TEXT | Set by external service |
| `updated_at` | TEXT | Order last updated time |

**Constraint**: `UNIQUE(shop_domain, shopify_order_id)`

### reconcile_cursors

| Column | Type | Description |
|--------|------|-------------|
| `shop_domain` | TEXT | Primary key |
| `last_processed_at` | TEXT | ISO datetime cursor |

## Ownership Rules

- **This worker owns**: `shopify_order_id`, `shopify_customer_id`, `firebase_user_id`, `created_at`, `updated_at`, `species`
- **External service owns**: `received_at`, `active_at`
- The upsert logic preserves `received_at` and `active_at` on conflict

## Local Development

```bash
# Run with local D1
wrangler dev --local

# Trigger cron manually
curl "http://localhost:8787/__scheduled?cron=0+*+*+*+*"
curl "http://localhost:8787/__scheduled?cron=15+*+*+*+*"
```

## Project Structure

```
src/
├── index.ts      # Scheduled handler, orchestration
├── shopify.ts    # GraphQL client, pagination
├── species.ts    # SKU → species mapping
├── db.ts         # D1 helpers
└── mysql.ts      # Hyperdrive MySQL helpers

migrations/
├── 0001_init.sql     # starter_populations table
└── 0002_cursors.sql  # reconcile_cursors table

wrangler.jsonc        # Worker configuration
```
