-- Coupon-book DEALS read from the public Costco Insider feed (CLAUDE.md,
-- Exception 2). The owner starts each read; the server fetches a page image
-- once, the browser reads it (OCR) and saves only the deal facts below. The
-- images are never stored. Every deal links back to its source page.

-- One row per page image of a current book, recorded when the owner lists the
-- books. read_at is set once its deals are saved; a read page is never fetched again.
CREATE TABLE coupon_pages (
  page_url TEXT PRIMARY KEY,
  post_url TEXT NOT NULL,
  title TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_to TEXT NOT NULL CHECK (valid_to >= valid_from),
  listed_at TEXT NOT NULL,
  read_at TEXT,
  offer_count INTEGER CHECK (offer_count IS NULL OR offer_count >= 0),
  CHECK ((read_at IS NULL) = (offer_count IS NULL))
);

-- One row per item number on a coupon. Amounts read automatically: null when
-- the page did not show one clearly.
CREATE TABLE coupon_deals (
  page_url TEXT NOT NULL REFERENCES coupon_pages (page_url) ON DELETE CASCADE,
  item_number TEXT NOT NULL,
  product_text TEXT NOT NULL,
  amount_off_cents INTEGER CHECK (amount_off_cents IS NULL OR amount_off_cents > 0),
  your_cost_cents INTEGER CHECK (your_cost_cents IS NULL OR your_cost_cents > 0),
  purchase_limit INTEGER CHECK (purchase_limit IS NULL OR purchase_limit > 0),
  PRIMARY KEY (page_url, item_number)
);
CREATE INDEX coupon_deals_item ON coupon_deals (item_number);

-- Tracked opportunities may now take their price from a coupon book.
-- SQLite cannot change a CHECK in place: rebuild the table, keeping every row.
CREATE TABLE price_adjustment_opportunities_v2 (
  line_id TEXT PRIMARY KEY,
  item_number TEXT NOT NULL,
  description TEXT NOT NULL,
  purchase_date TEXT NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('warehouse', 'online', 'synthetic')),
  warehouse TEXT,
  quantity REAL NOT NULL CHECK (quantity > 0),
  paid_unit_cents INTEGER NOT NULL CHECK (paid_unit_cents > 0),
  price_now_cents INTEGER NOT NULL CHECK (price_now_cents > 0 AND price_now_cents < paid_unit_cents),
  price_source TEXT NOT NULL CHECK (price_source IN ('photo', 'typed', 'coupon')),
  purchase_limit INTEGER CHECK (purchase_limit IS NULL OR purchase_limit > 0),
  qualifying_quantity REAL NOT NULL CHECK (qualifying_quantity > 0),
  savings_cents INTEGER NOT NULL CHECK (savings_cents > 0),
  deadline TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'claimed', 'dismissed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  CHECK ((status = 'open' AND resolved_at IS NULL) OR (status <> 'open' AND resolved_at IS NOT NULL))
);
INSERT INTO price_adjustment_opportunities_v2 SELECT * FROM price_adjustment_opportunities;
DROP TABLE price_adjustment_opportunities;
ALTER TABLE price_adjustment_opportunities_v2 RENAME TO price_adjustment_opportunities;
CREATE INDEX price_adjustment_opportunities_item ON price_adjustment_opportunities (item_number);
