/** The schema exactly as version 0.5.2 created it. Later changes are migration steps, never edits here. */
export const BASE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tracked_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    marketplace TEXT NOT NULL,
    region TEXT NOT NULL,
    external_id TEXT NOT NULL,
    bucket TEXT NOT NULL,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    image_url TEXT,
    currency TEXT NOT NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    listed_price REAL,
    coupon_discount REAL NOT NULL DEFAULT 0,
    coupon_text TEXT,
    shipping_cost REAL NOT NULL DEFAULT 0,
    effective_price REAL,
    target_price REAL,
    sensitivity TEXT,
    in_stock INTEGER NOT NULL DEFAULT 1,
    is_prime INTEGER NOT NULL DEFAULT 0,
    seller_name TEXT,
    listing_type TEXT NOT NULL DEFAULT 'fixed',
    auction_ends_at TEXT,
    camel_atl_price REAL,
    camel_avg_90d REAL,
    median_90d REAL,
    lowest_observed REAL,
    highest_observed REAL,
    deal_score INTEGER NOT NULL DEFAULT 0,
    deal_tier TEXT NOT NULL DEFAULT 'unknown',
    score_reasons_json TEXT NOT NULL DEFAULT '[]',
    freshness_status TEXT NOT NULL DEFAULT 'baseline_only',
    last_checked_at TEXT,
    last_synced_at TEXT,
    last_alerted_at TEXT,
    last_alerted_price REAL,
    snoozed_until TEXT,
    dismissed_deal_at TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(marketplace, region, external_id)
  );

  CREATE INDEX IF NOT EXISTS idx_tracked_items_bucket_status
    ON tracked_items(bucket, status);
  CREATE INDEX IF NOT EXISTS idx_tracked_items_score
    ON tracked_items(deal_tier, deal_score DESC);

  CREATE TABLE IF NOT EXISTS price_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES tracked_items(id) ON DELETE CASCADE,
    listed_price REAL,
    coupon_discount REAL NOT NULL DEFAULT 0,
    shipping_cost REAL NOT NULL DEFAULT 0,
    effective_price REAL,
    in_stock INTEGER NOT NULL DEFAULT 1,
    source TEXT NOT NULL,
    recorded_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_price_snapshots_item_time
    ON price_snapshots(item_id, recorded_at DESC);

  CREATE TABLE IF NOT EXISTS radar_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    keywords_json TEXT NOT NULL,
    exclude_keywords_json TEXT NOT NULL DEFAULT '[]',
    max_price REAL,
    min_rfd_score INTEGER,
    min_drop_pct REAL,
    sources_json TEXT NOT NULL DEFAULT '["rfd","camel","ebay"]',
    notify_discord INTEGER NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS radar_deals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rule_id INTEGER REFERENCES radar_rules(id) ON DELETE SET NULL,
    source TEXT NOT NULL,
    external_key TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    merchant TEXT,
    image_url TEXT,
    price REAL,
    currency TEXT NOT NULL,
    community_score INTEGER,
    drop_pct REAL,
    deal_score INTEGER NOT NULL DEFAULT 0,
    reasons_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'new',
    alerted_at TEXT,
    discovered_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_radar_deals_status
    ON radar_deals(status, discovered_at DESC);

  CREATE TABLE IF NOT EXISTS sync_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    bucket TEXT NOT NULL,
    items_seen INTEGER NOT NULL DEFAULT 0,
    items_added INTEGER NOT NULL DEFAULT 0,
    items_updated INTEGER NOT NULL DEFAULT 0,
    items_archived INTEGER NOT NULL DEFAULT 0,
    alerts_sent INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'ok',
    detail TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS alert_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER REFERENCES tracked_items(id) ON DELETE SET NULL,
    radar_deal_id INTEGER REFERENCES radar_deals(id) ON DELETE SET NULL,
    channel TEXT NOT NULL DEFAULT 'discord',
    title TEXT NOT NULL,
    effective_price REAL,
    currency TEXT NOT NULL,
    deal_score INTEGER,
    trigger_reason TEXT NOT NULL,
    status TEXT NOT NULL,
    detail TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_alert_logs_created
    ON alert_logs(created_at DESC);

  CREATE TABLE IF NOT EXISTS ebay_hunts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    query TEXT NOT NULL,
    include_keywords_json TEXT NOT NULL DEFAULT '[]',
    exclude_keywords_json TEXT NOT NULL DEFAULT '[]',
    canada_only INTEGER NOT NULL DEFAULT 1,
    condition_filter TEXT NOT NULL DEFAULT 'any',
    buying_format TEXT NOT NULL DEFAULT 'all',
    target_price REAL,
    notify_discord INTEGER NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1,
    market_median_cad REAL,
    lowest_landed_cad REAL,
    steal_count INTEGER NOT NULL DEFAULT 0,
    listing_count INTEGER NOT NULL DEFAULT 0,
    verdict TEXT,
    last_researched_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS ebay_hunt_listings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    hunt_id INTEGER NOT NULL REFERENCES ebay_hunts(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    image_url TEXT,
    condition_label TEXT,
    listing_type TEXT NOT NULL DEFAULT 'fixed',
    listed_price REAL NOT NULL,
    shipping_cost REAL NOT NULL DEFAULT 0,
    landed_price REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'CAD',
    pct_below_median REAL,
    deal_score INTEGER NOT NULL DEFAULT 0,
    deal_tier TEXT NOT NULL DEFAULT 'fair',
    reasons_json TEXT NOT NULL DEFAULT '[]',
    is_sold_comp INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    alerted_at TEXT,
    discovered_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(hunt_id, external_id)
  );

  CREATE INDEX IF NOT EXISTS idx_ebay_hunt_listings_hunt_status
    ON ebay_hunt_listings(hunt_id, status, deal_score DESC);

  CREATE TABLE IF NOT EXISTS cross_market_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    amazon_item_id INTEGER NOT NULL UNIQUE REFERENCES tracked_items(id) ON DELETE CASCADE,
    query TEXT NOT NULL,
    include_keywords_json TEXT NOT NULL DEFAULT '[]',
    exclude_keywords_json TEXT NOT NULL DEFAULT '[]',
    canada_only INTEGER NOT NULL DEFAULT 1,
    condition_filter TEXT NOT NULL DEFAULT 'any',
    buying_format TEXT NOT NULL DEFAULT 'bin',
    enabled INTEGER NOT NULL DEFAULT 1,
    notify_discord INTEGER NOT NULL DEFAULT 1,
    amazon_all_in_cad REAL,
    best_ebay_all_in_cad REAL,
    ebay_median_all_in_cad REAL,
    normal_reference_all_in_cad REAL,
    winner TEXT NOT NULL DEFAULT 'pending',
    savings_cad REAL,
    savings_pct REAL,
    best_match_score INTEGER NOT NULL DEFAULT 0,
    best_match_tier TEXT,
    match_count INTEGER NOT NULL DEFAULT 0,
    verdict TEXT,
    last_compared_at TEXT,
    last_alerted_at TEXT,
    last_alerted_price REAL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cross_market_matches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    link_id INTEGER NOT NULL REFERENCES cross_market_links(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    image_url TEXT,
    condition_label TEXT,
    listing_type TEXT NOT NULL DEFAULT 'fixed',
    listed_price REAL NOT NULL,
    shipping_cost REAL NOT NULL DEFAULT 0,
    import_charges REAL NOT NULL DEFAULT 0,
    estimated_tax REAL NOT NULL DEFAULT 0,
    all_in_price REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'CAD',
    is_cross_border INTEGER NOT NULL DEFAULT 0,
    seller_location TEXT,
    relevance_score INTEGER NOT NULL DEFAULT 0,
    savings_vs_amazon_cad REAL,
    savings_vs_amazon_pct REAL,
    savings_vs_normal_cad REAL,
    savings_vs_normal_pct REAL,
    deal_score INTEGER NOT NULL DEFAULT 0,
    deal_tier TEXT NOT NULL DEFAULT 'amazon_wins',
    reasons_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'active',
    alerted_at TEXT,
    discovered_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(link_id, external_id)
  );

  CREATE INDEX IF NOT EXISTS idx_cross_market_matches_link_status
    ON cross_market_matches(link_id, status, deal_score DESC);
`;
