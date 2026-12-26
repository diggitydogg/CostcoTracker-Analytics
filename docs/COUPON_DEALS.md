# Coupon-book deals

"What in the current Costco coupon book have I bought — and did I pay more for any of it in the last 30 days?"

On the dashboard's **Scan** page (cloud mode), the **Coupon book deals** panel reads the current Costco coupon books from the public Costco Insider feed and matches them to the owner's own purchases. The idea comes from [costco-adjust](https://github.com/rmcf1/costco-adjust) (MIT); this is a TypeScript reimplementation that reads the pages in the owner's browser.

This is CLAUDE.md's **Exception 2**. It is the only third-party site the app reads; costco.com is never fetched.

## What happens, and when

Nothing happens until the owner presses a button. There is no background or scheduled fetching.

1. **Check for coupon books.** The owner's cloud fetches `https://www.costcoinsider.com/feed/` once and keeps the coupon-book and weekly-coupon posts that have not ended. It reads each post's dates from its own words ("coupons run from December 21st through January 18th"); posts without readable dates are skipped. It also records each listed page image, so a page can later be fetched without fetching the feed again.
2. **Read N new pages.** For each page not read before, one after another:
   - the cloud fetches the image (`GET /api/deals/page-image`). It must be a page the owner listed in the last two days, of a book that has not ended, and it must be unread. The image is streamed to the browser and not stored;
   - the browser reads it with the app's self-hosted Tesseract OCR. The page is enlarged 2x and only its green channel is kept, as costco-adjust does;
   - `parseCouponPage` turns the words and their positions into coupons;
   - the browser saves those deal facts (`POST /api/deals/pages`). The page is then marked read and is never fetched again.

   **Stop after this page** ends the run. A failure also stops it; the pages read so far stay saved.

Each request to the site is a plain `GET` with the User-Agent `CostcoTrackerAnalytics/1.0 (personal coupon-book reader; owner-triggered)`. It carries no cookies, no referrer, and no data about the owner or their purchases. The site's robots.txt (checked December 2026) allows `/feed/` and `/wp-content/uploads/`. The site has no terms-of-use page; its pages carry a copyright notice. Only facts are kept (item numbers, amounts, dates, limits); the images and their layout are not. If the site ever disallows this, the feature must stay off.

## What is read from a page (`src/analytics/deals/couponPage.ts`, pure and tested)

A coupon page is a grid of coupons. The parser does not read it line by line, because OCR lines run across columns. Instead, each `Item 1234567, 2345678` group is paired by position with what belongs to its coupon:

- **Amount off**, from either of two places:
  - the price box near the item numbers ("Instant Savings -6.00"), the most reliable source;
  - otherwise a single "$N OFF" line above the items, in the same column.

  If a coupon shows several different amounts ("$5 OFF Pre-Workout AND/OR $19 OFF Whey"), they are not attached to its items, because which item gets which amount is not known.
- **Sale price** ("YOUR COST $12.99"), from the price box.
- **Limit** ("LIMIT 2", "LIMIT 15 EACH"). "NO LIMIT 36 oz" is not read as a limit.
- **Product text**: the words of the coupon, for display only.

**Not read:** the big "SAVE $N" banner. Its cents are printed small and raised, and OCR reads it wrong both ways: "$4.40" came out as "$41", and "$150" as "$1". A coupon with only a banner is saved with no amount ("amount not read, see the page"). Coupons whose items say "Item numbers vary" have no item numbers, so they are not saved.

During development the January 2027 book (21 pages) was read two ways. In Node, 130 coupons with 183 item numbers were found; 36 got a confirmed amount and 34 a sale price. In Chromium through the app, 199 item numbers were saved, in about 3 to 5 seconds per page. Every amount and limit spot-checked against the page images was correct. The parser favours precision over recall: a missing amount sends the owner to the page, while a wrong one would mislead them.

## Matching (`src/analytics/deals/dealMatch.ts`, pure and tested)

Deals are matched in the browser to the owner's synced purchases by item number, ignoring leading zeros.

- **Price adjustments you may be able to claim.** The deal is on now, and a warehouse purchase from the last 30 days cost more.
  - With the coupon's sale price, the check is exact: the same `checkPriceAdjustment` the Scan page and the server use, with the coupon's limit.
  - With only an amount off, the price now is an **estimate**: the price paid before the coupon started, minus the amount. Only purchases from before the coupon started count, since later ones may already have had the discount.

  **Check price adjustment** opens the Scan page's check with the item and the book's price, which the owner still picks. **Track until I claim it** saves the opportunity with the price source `coupon`.
- **On sale: things you have bought.** Every other deal for an item the owner has bought, most-bought first, including upcoming books.

Every deal links to its page image and to the post it came from, and says it was read automatically.

## On the iPhone

The CostcoTracker iOS app downloads the saved deals (`GET /api/deals` with its device token) when it opens and on refresh. It keeps them on the phone, so checks work in the store without a signal. Matching runs on the phone against its own purchases, with the same rules. Pages are only read here on the website; the phone never contacts Costco Insider.

## Storage (migration `0004_coupon_deals.sql`)

- `coupon_pages`: one row per page image of a listed book (page URL, post URL, title, validity dates, `listed_at`, `read_at`, offer count).
- `coupon_deals`: one row per item number on a coupon (page URL, item number, product text, amount off, sale price, limit).
- No images, OCR text or user data are stored. Books that ended more than 60 days ago are removed with their deals.
- `0004` also rebuilds `price_adjustment_opportunities` so that `price_source` may be `coupon`. All rows are kept.

## API (owner only, except as noted)

| Endpoint | Does |
| --- | --- |
| `GET /api/deals` | Saved deals that have not ended. Reads D1 only; nothing is fetched. The owner's enrolled iPhone may also call this (device token), to check deals in the store. |
| `GET /api/deals/books` | Fetches the feed once; returns current books and which pages were read. Rate-limited (6 per 10 minutes). |
| `GET /api/deals/page-image?url=` | Fetches one listed, unread page image; `no-store`. Rate-limited (60 per 10 minutes). 409 if already read; 404 if not listed recently or the book has ended. |
| `POST /api/deals/pages` | `{ pageUrl, offers: [{ itemNumbers, productText, amountOffCents, yourCostCents, limit }] }`, strict. Dates and source come from the recorded listing, not the browser. |

Before migration 0004 is applied, the deals endpoints answer 503 `deals_not_configured`. Apply it with `npm run db:migrate:remote`.

## Free tier

Each request makes at most one outbound request, well under the Workers subrequest limit. OCR runs in the browser, not on Cloudflare. A month's book is about 20 page requests, made once.
