# Privacy Design

CostcoTracker Analytics is **owner-controlled and privacy-first**. It is a single-user app. The owner deploys it to their own Cloudflare account, and the data goes nowhere else. The full design is in `docs/CLOUD_ARCHITECTURE.md` §9.

## Where data lives

| Place | What | Role |
|---|---|---|
| CostcoTracker iOS | Everything it collects, including Costco sign-in | Source of truth. Costco credentials **never** leave the device. |
| Cloudflare D1 (owner's account) | Export V1 analytics fields only | Durable analytics store. |
| Browser (IndexedDB) | A cached copy of the analytics data | Optional, per device, can be deleted. |

Cloudflare acts as a data processor for the owner. D1 is encrypted at rest by Cloudflare, but the data is **not** end-to-end encrypted, so Cloudflare can technically access it. The owner accepts this trade-off by deploying the cloud mode. Section 13 of the architecture document describes the self-hosted alternative.

## What is never stored in the cloud
- Costco cookies, passwords, tokens or any session material.
  - The sync API rejects payloads containing credential-like or barcode-like field names.
- Receipt or transaction barcodes, synthetic `WHSE_` keys, online order numbers.
  - Opaque, keyed-hash IDs are used instead.
- Payment card data, account profile, return photos, device identifiers, IP addresses.

Owner access keys, session tokens, device tokens and enrollment codes are stored only as SHA-256 digests.

## Third parties

The application must not transmit analytics data to:
- an analytics provider
- an error-reporting provider
- an AI provider
- any party other than the owner's own deployment

This holds unless a feature explicitly asks for permission and clearly describes the exact data being sent. Such features are the optional AI category suggestions and product identification by web search, described below.

The browser enforces this with a Content Security Policy of `connect-src 'self'`. The page can only call the owner's own same-origin API, never a third-party origin. There are no analytics, telemetry, web fonts or CDNs.

The cloud sign-in uses the owner access key:
- The key is only sent to the owner's own API.
- It is never written to browser storage.
- Only an HttpOnly session cookie is kept.

## Local browser cache
- Stored in IndexedDB on the current browser/device.
- Clearly indicated when present.
- A visible `Forget imported data` action removes the dataset and derived local caches.
- Forgetting local data does not delete cloud data. Cloud data is removed by the owner, either by deleting records or by deleting the D1 database.

## Telemetry

No behavioral analytics or advertising trackers. Server logs contain only route, status and error code, never request bodies or record values.

## AI categorization

AI category suggestions are **optional**, available only in cloud mode, and run only when the owner clicks **Suggest categories with AI**. The panel states exactly what is sent before the click. They use **Cloudflare Workers AI** through the owner's own Cloudflare account, the same provider that already hosts the deployment. No other AI provider or API key is involved, and the browser still only talks to its own origin.

Request payload (enforced by a strict schema and tests):
- item number
- up to 3 item description variants (cleaned, at most 120 characters each)

Never sent: receipt/order IDs or numbers, barcodes, purchase dates, warehouse or location, prices, spend, quantities, returns or adjustment amounts, other receipt contents, or any account, session, device or Costco credential data.

AI output is a suggested category, never source truth. Nothing changes until the owner accepts or edits a suggestion, which then becomes an ordinary browser-side category override. Suggestions are not stored in the cloud. Details: `docs/AI_CATEGORY_SUGGESTIONS.md`.

## Photo-to-product matching

Owner-triggered, on the **Scan** page (take a picture, then choose **Identify this item**). On-device reading also works in local-file mode; the AI and search steps are cloud-only.

- **On the device first.** Barcodes and text are read on the device (OCR in the browser, self-hosted) and matched against the owner's own purchases in the browser. Nothing is sent anywhere for this.
- **AI only when the owner asks.** If the item isn't identified and the owner clicks **Analyze photo with AI**, one re-encoded photo is sent to Workers AI in the owner's own Cloudflare account. It has no metadata (location, device and time are removed) and goes with a fixed instruction. Nothing else is sent: no purchases, receipts, prices, dates, warehouses or account data.
- **Search with text only.** If still needed, the brand, product name and variant read from the photo are searched as described below. The photo is never sent to the search provider.
- **Nothing is stored.** The app keeps no photo, evidence or result. Saving a product identity is a separate, explicit owner action.

Details: `docs/PHOTO_MATCHING.md`.

## Price-adjustment checks and tracking

On the **Scan** page, **Check price adjustment** compares a price the owner saw (picked from prices read on the photo, or typed — never guessed) with their own purchases of that item, in the browser. Nothing is sent anywhere for the check, and costco.com is never scraped.

**Track until I claim it** (cloud only) sends the owner's own cloud just the item number, the price seen, an optional purchase limit, whether the price came from a photo, was typed or came from a coupon book, and the owner's date. The server recomputes every amount from the synced purchases and stores, per qualifying purchase line, a snapshot of that purchase (date, warehouse label, recorded unit price, quantity), the estimate, the deadline and the owner's status (open, claimed, dismissed). No photo, receipt barcode or order number is stored. Details: `docs/PRICE_ADJUSTMENTS.md`.

## Coupon-book deals (Costco Insider)

Cloud only, owner-triggered (**Check for coupon books**, then **Read N new pages** on the Scan page). The owner's cloud fetches the public RSS feed of costcoinsider.com and the page images of current coupon books. Each request is a plain GET with an honest User-Agent. It sends no data about the owner: no purchases, item numbers, identifiers or cookies. Each page is fetched once, read (OCR) in the owner's browser, and not stored. Only the deal facts are saved in the owner's D1: item number, product text, amount off or sale price, dates, limit, and a link to the source page. Matching the deals to purchases happens in the browser. Every deal is labelled as read automatically and links to its page. This is the only third-party site the app reads. Details: `docs/COUPON_DEALS.md`.

## Product identification (web search)

Optional and cloud-only. It runs only when the owner clicks **Suggest categories with AI**, which first looks up Uncategorized item numbers that are not yet in the owner's local product catalog.

For such an item number, the server sends **only** the word "Costco", the Costco item number and the abbreviated receipt description to the Brave Search API, using the owner's own `SEARCH_API_KEY`. One of the up-to-three queries is a Brave `site:app.warehouserunner.com` search that carries the item number only. This is the only feature that sends data to a party other than Cloudflare (the coupon-book feed above only fetches public pages and sends nothing). It never sends a barcode, order number, date, warehouse, price, quantity, purchase history, or account or device data. No website, including costco.com and Warehouse Runner, is fetched or scraped for this.

Search results are used **transiently**, inside that one request, to resolve the product. They are then discarded: no titles, snippets, URLs, thumbnails, rankings or responses are stored. What is kept in the owner's D1 is the owner's own catalog record for the item number: canonical name, brand, product type, confidence, how it was resolved, and timestamps. A resolved item number is never searched again. The owner can also confirm an unresolved item's identity by hand; only the owner's typed name, brand and type are saved, as an owner-confirmed record. A match supported by only one ordinary source is not saved as an identity; Costco's own page, a Warehouse Runner product page for that exact item number, or two agreeing independent sources are required. Details: `docs/PRODUCT_IDENTIFICATION.md`.

## Demo / testing data

Only synthetic purchase data may be committed to the repository.
