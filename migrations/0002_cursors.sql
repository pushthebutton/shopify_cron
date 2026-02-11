-- Migration: 0002_cursors.sql
-- Creates the reconcile_cursors table for tracking Shopify scan progress

CREATE TABLE IF NOT EXISTS reconcile_cursors (
    shop_domain TEXT PRIMARY KEY,
    last_processed_at TEXT NOT NULL
);
