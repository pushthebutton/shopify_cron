-- Migration: 0001_init.sql
-- Creates the starter_populations table with all required columns and indexes

CREATE TABLE IF NOT EXISTS starter_populations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shop_domain TEXT NOT NULL,
    shopify_order_id TEXT NOT NULL,
    shopify_customer_id TEXT DEFAULT NULL,
    firebase_user_id TEXT DEFAULT NULL,
    created_at TEXT NOT NULL,
    species TEXT NOT NULL,
    received_at DATETIME DEFAULT NULL,
    active_at DATETIME DEFAULT NULL,
    updated_at TEXT NOT NULL,
    beehome_id INTEGER REFERENCES beehomes(id),
    UNIQUE(shop_domain, shopify_order_id)
);

-- Index for cursor-based queries (shop + created_at)
CREATE INDEX IF NOT EXISTS sp_shop_created_idx
ON starter_populations(shop_domain, created_at);

-- Index for species filtering
CREATE INDEX IF NOT EXISTS sp_species_idx
ON starter_populations(species);

-- Index for shopify_customer_id lookups (used by backfill)
CREATE INDEX IF NOT EXISTS sp_shopify_customer_idx
ON starter_populations(shop_domain, shopify_customer_id);

-- Index for firebase_user_id lookups
CREATE INDEX IF NOT EXISTS sp_firebase_user_idx
ON starter_populations(shop_domain, firebase_user_id);
