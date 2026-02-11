# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

Cloudflare Worker with two hourly cron jobs that sync Shopify starter population orders to D1 and backfill Firebase user IDs from MySQL via Hyperdrive.

## Commands

```bash
npm run dev              # Local dev server (local D1, no Hyperdrive)
npm run dev:remote       # Dev server against remote D1/Hyperdrive (--env dev)
npm run typecheck        # TypeScript check (tsc --noEmit)
npm run deploy:dev       # Deploy to dev environment
npm run deploy:prod      # Deploy to production

# D1 migrations
npm run migrate:local    # Apply migrations to local D1
npm run migrate:dev      # Apply migrations to remote dev D1
npm run migrate:prod     # Apply migrations to production D1

# Trigger crons locally (dev server must be running)
npm run trigger:cron-a   # Shopify sync
npm run trigger:cron-b   # Firebase backfill
```

There are no tests or linting configured.

## Architecture

Two cron jobs share D1 (`starter_populations` table):

- **Cron A** (`0 * * * *`): Queries Shopify GraphQL for orders updated since a cursor, matches SKUs against `species.ts`, upserts to D1. Uses a 10-minute overlap window to avoid missing orders near the boundary.
- **Cron B** (`15 * * * *`): Finds D1 rows missing `firebase_user_id`, batch-queries MySQL `BADM_CONTACTS_T` via Hyperdrive for `SHOPIFY_ID -> FIREBASE_ID` mappings, writes them back to D1.

Both crons also have HTTP trigger endpoints: `GET /trigger/sync` and `GET /trigger/backfill`.

## Key Constraints

- **Hyperdrive MySQL does not support prepared statements.** Always use `connection.query()`, never `connection.execute()` (see `mysql.ts`).
- **Upserts are non-destructive.** The D1 upsert never overwrites `species`, `created_at`, `firebase_user_id`, `received_at`, or `active_at`. External services own `received_at` and `active_at`.
- **Subrequest budget.** `MAX_PAGES_PER_SHOP = 20` (~1000 orders) keeps Shopify API calls within Cloudflare's bundled subrequest limit of 50.
- **Multi-shop support.** Shops are configured via env vars (`SHOP_CH_*`, `SHOP_DE_*`). A shop is skipped if any of its three vars (domain, client ID, client secret) are missing.

## Adding a New SKU/Species

Edit the `SKU_TO_SPECIES` map in `src/species.ts`. SKU matching is case-insensitive.
