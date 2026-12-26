# Price-adjustment checks

"I see this item cheaper now. Did I pay more for it in the last 30 days?"

On the dashboard's **Scan** page: take a picture of a shelf tag or sale sign (or type what you see), then choose **Check price adjustment**.

## Where the idea comes from

- **CostcoTracker iOS** already has this: scan a shelf price, and `DBManager.queryMatch` finds purchases of that item number within 30 days and queues the savings. The rules here are the same, so both apps agree.
- **[costco-adjust](https://github.com/rmcf1/costco-adjust)** (MIT, a self-hosted Python tracker) contributed two ideas adopted here:
  - per-member **purchase limits** ("LIMIT 2") cap the refundable units;
  - opportunities are **tracked** until the owner marks them claimed or dismissed, with lifetime savings.

  Its code was not copied: this is a TypeScript reimplementation over our own data model.

What was **not** adopted from costco-adjust, and why:

- **Automatic deal feeds.** costco-adjust downloads coupon-book scans from a third-party blog's RSS feed and OCRs them. That is scraping a third party's copyrighted pages; CLAUDE.md rules out scraping, and the fetching would make the app depend on someone else's site. Deals come only from the owner's own photo or typing.
- **Receipt parsing.** Receipts come from the iOS app's sync, which is already the source of truth.
- **Notifications** (ntfy, Home Assistant). Out of scope; possible later.

## Rules (`src/analytics/adjustments/priceAdjustment.ts`, pure and tested)

For one item number (leading zeros ignored), a price now, an optional purchase limit, and today's date:

- each purchase of the item is checked, newest first;
- it **qualifies** when:
  - it is dated within the last 30 days (inclusive);
  - its recorded net unit price (after instant savings) is above the price now;
  - it is not an online order (a warehouse price doesn't apply to costco.com orders);
  - the purchase limit, if any, still has units left;
- savings = (unit price paid − price now) × qualifying units;
- the deadline is the purchase date + 30 days.

Every purchase is listed, with the reason when it doesn't qualify: bought more than 30 days ago, paid this price or less, online order, undated, unit price not recorded, or over the limit. A missing unit price is never derived from the line total. Amounts are estimates; Costco decides.

The price now is **never guessed**. Prices read from the photo are offered as choices, and the owner picks one or types it.

## Tracking (cloud)

**Track until I claim it** saves the qualifying purchases to the owner's own D1 (`price_adjustment_opportunities`, migration `0003`).

| Endpoint (owner, same-origin) | Request | Response |
| --- | --- | --- |
| `GET /api/adjustments/opportunities` | — | `{ opportunities }`, an empty list before migration 0003 is applied |
| `POST /api/adjustments/opportunities` | `{ itemNumber, priceNowCents, limit \| null, source: 'photo' \| 'typed', today }` (strict) | `{ tracked, opportunities }` |
| `PATCH /api/adjustments/opportunities/:lineId` | `{ status: 'open' \| 'claimed' \| 'dismissed' }` (strict) | `{ opportunity }`; 404 if not tracked |

- **The server computes every amount.** The client sends no line IDs or savings. The server reads the synced purchases of the item and runs the same pure function.
- `today` must be within a day of the server's date (time zones), so the window can't be moved.
- Tracking again at a lower price improves an **open** opportunity. A higher price never lowers it. Claimed and dismissed ones are never changed.
- Each row keeps a snapshot of the purchase (date, warehouse label, unit price, quantity), so it stays explainable if a later sync changes the line. The tracked list links to the receipt while the line is still synced.
- These are **opportunities**, not recorded `priceAdjustment`s. Recorded adjustments still come only from the iOS export.
- Before migration 0003 is applied, tracking answers 503 `adjustments_not_configured`. Apply it with `npm run db:migrate:remote`.

## Testing

- `src/analytics/adjustments/priceAdjustment.test.ts`:
  - the inclusive 30-day window;
  - every not-eligible reason;
  - leading zeros;
  - purchase limits across purchases;
  - reading prices from text.
- `server/test/adjustments.test.ts`:
  - only qualifying lines are tracked;
  - improve, never worsen;
  - status changes;
  - limits;
  - strict requests: no client amounts, a plausible date, owner-only, same-origin;
  - database CHECKs;
  - behavior before the migration.
- `src/ui/scan/Scan.test.tsx`: photo → price chosen → each purchase explained → tracked; typed item and price with a limit; Identify → Check price adjustment; ticking off tracked items.
