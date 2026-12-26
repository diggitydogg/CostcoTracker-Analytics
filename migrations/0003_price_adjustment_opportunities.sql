-- Price-adjustment OPPORTUNITIES the owner chose to track: a purchase line
-- (synced from the iOS app) that cost more than a price the owner saw later
-- (a shelf tag or sale sign photographed, or typed). One row per purchase
-- line. Not a recorded adjustment: those are `price_adjustments`, synced from
-- the iOS app (CLAUDE.md terminology).
--
-- The row keeps a snapshot of the purchase it was computed from (date,
-- warehouse label, recorded unit price, quantity), so it stays explainable if
-- a later sync changes or removes the line. No receipt barcodes, order
-- numbers, photos or search results are stored here.
CREATE TABLE price_adjustment_opportunities (
  line_id TEXT PRIMARY KEY,
  item_number TEXT NOT NULL,
  description TEXT NOT NULL,
  purchase_date TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('warehouse', 'online', 'synthetic')),
  warehouse TEXT,
  quantity REAL NOT NULL CHECK (quantity > 0),
  paid_unit_cents INTEGER NOT NULL CHECK (paid_unit_cents > 0),
  -- The price the owner saw, and how they gave it.
  price_now_cents INTEGER NOT NULL CHECK (price_now_cents > 0 AND price_now_cents < paid_unit_cents),
  price_source TEXT NOT NULL CHECK (price_source IN ('photo', 'typed')),
  purchase_limit INTEGER CHECK (purchase_limit IS NULL OR purchase_limit > 0),
  qualifying_quantity REAL NOT NULL CHECK (qualifying_quantity > 0),
  -- Estimated refund: (paid unit − price now) × qualifying quantity, computed by the server.
  savings_cents INTEGER NOT NULL CHECK (savings_cents > 0),
  -- Last day to ask (purchase date + 30 days).
  deadline TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'claimed', 'dismissed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  CHECK ((status = 'open' AND resolved_at IS NULL) OR (status <> 'open' AND resolved_at IS NOT NULL))
);
CREATE INDEX price_adjustment_opportunities_item ON price_adjustment_opportunities (item_number);
