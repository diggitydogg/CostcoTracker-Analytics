/**
 * Coupon-book deals (owner-only). CLAUDE.md, Exception 2:
 * - Only costcoinsider.com's public feed and its coupon-page images are
 *   fetched, only when the owner asks, with an honest User-Agent and nothing
 *   else (no cookies, no referrer, no user data).
 * - A page image is fetched only if it belongs to a current book the owner
 *   just listed from the feed and has not been read before; it is streamed to the owner's browser for
 *   OCR and never stored.
 * - Only deal facts are saved, with a link to their source page.
 */
import { COUPON_FEED_URL, COUPON_USER_AGENT, currentBooks, isCouponImageUrl, parseCouponFeed, type CouponBook } from '../src/analytics/deals/couponFeed'
import type { CouponBookStatus, Deal, SavePageRequest } from '../src/analytics/deals/dealProtocol'
import type { SqlDatabase } from './db'
import { ApiError } from './http'

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>

/** Best-effort per-isolate limits: listing books (one feed request each) and reading pages. */
export const COUPON_FEED_RATE_LIMIT = { maxRequests: 6, windowMs: 10 * 60 * 1000 } as const
export const COUPON_PAGE_RATE_LIMIT = { maxRequests: 60, windowMs: 10 * 60 * 1000 } as const

const MAX_FEED_BYTES = 2 * 1024 * 1024
const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const TIMEOUT_MS = 15_000

const missing = (error: unknown) => error instanceof Error && /no such table:?\s*coupon_(pages|deals)/i.test(error.message)
const notConfigured = () => new ApiError(503, 'deals_not_configured', 'Coupon-book deals are not set up on this cloud yet: apply the D1 migrations (0004), then try again.')

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (missing(error)) throw notConfigured()
    throw error
  }
}

/** A plain GET: the honest User-Agent and nothing else. */
async function get(fetchImpl: FetchFn, url: string, accept: string): Promise<Response> {
  let res: Response
  try {
    res = await fetchImpl(url, {
      method: 'GET',
      headers: { 'user-agent': COUPON_USER_AGENT, accept },
      credentials: 'omit',
      redirect: 'manual', // Workers has no 'error'; a redirect is not ok, so it is refused below
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    throw new ApiError(502, 'coupon_site_unavailable', 'Costco Insider could not be reached. Try again later.')
  }
  if (!res.ok) throw new ApiError(502, 'coupon_site_unavailable', `Costco Insider answered ${res.status}. Try again later.`)
  return res
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length') ?? 0)
  if (declared > max) throw new ApiError(502, 'coupon_too_large', 'The coupon page was larger than expected and was not read.')
  const buf = new Uint8Array(await res.arrayBuffer())
  if (buf.byteLength > max) throw new ApiError(502, 'coupon_too_large', 'The coupon page was larger than expected and was not read.')
  return buf
}

async function feedBooks(fetchImpl: FetchFn, today: string): Promise<CouponBook[]> {
  const res = await get(fetchImpl, COUPON_FEED_URL, 'application/rss+xml, application/xml;q=0.9')
  const xml = new TextDecoder().decode(await readCapped(res, MAX_FEED_BYTES))
  return currentBooks(parseCouponFeed(xml), today)
}

type PageRow = { page_url: string; post_url: string; title: string; valid_from: string; valid_to: string; listed_at: string; read_at: string | null }

const todayOf = (now: Date) => now.toISOString().slice(0, 10)
/** A listed page may be fetched for this long after the owner listed the books. */
const LISTING_TTL_MS = 2 * 86_400_000

/**
 * Current and upcoming books from the feed (one request), with which pages
 * were already read. Their pages are recorded so the page endpoint can check
 * against them without fetching the feed again.
 */
export async function listCouponBooks(db: SqlDatabase, fetchImpl: FetchFn, now: Date): Promise<CouponBookStatus[]> {
  return guarded(async () => {
    await db.first('SELECT 1 FROM coupon_pages LIMIT 1') // fails before any fetch if the migration is missing
    const books = await feedBooks(fetchImpl, todayOf(now))
    const at = now.toISOString()
    const pages = books.flatMap((b) => b.pages.map((url) => ({ url, b })))
    if (pages.length > 0) {
      await db.batch(
        pages.map(({ url, b }) => ({
          sql: `INSERT INTO coupon_pages (page_url, post_url, title, valid_from, valid_to, listed_at, read_at, offer_count) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)
                ON CONFLICT (page_url) DO UPDATE SET listed_at = excluded.listed_at WHERE coupon_pages.read_at IS NULL`,
          params: [url, b.postUrl, b.title, b.validFrom, b.validTo, at],
        })),
      )
    }
    const read = new Set(
      pages.length === 0
        ? []
        : (await db.all<{ page_url: string }>(`SELECT page_url FROM coupon_pages WHERE read_at IS NOT NULL AND page_url IN (${pages.map(() => '?').join(', ')})`, pages.map((p) => p.url))).map((r) => r.page_url),
    )
    return books.map((b) => ({ ...b, pages: b.pages.map((url) => ({ url, read: read.has(url) })) }))
  })
}

/** A page the owner listed recently and has not read yet; throws otherwise. */
async function unreadListedPage(db: SqlDatabase, pageUrl: string, now: Date): Promise<PageRow> {
  if (!isCouponImageUrl(pageUrl)) throw new ApiError(400, 'invalid_request', 'That is not a coupon-book page image.')
  const row = await db.first<PageRow>('SELECT * FROM coupon_pages WHERE page_url = ?', [pageUrl])
  if (row?.read_at) throw new ApiError(409, 'page_already_read', 'This page was already read; its deals are saved.')
  if (!row || now.getTime() - Date.parse(row.listed_at) > LISTING_TTL_MS || row.valid_to < todayOf(now)) {
    throw new ApiError(404, 'page_not_current', 'That page is not in a current coupon book. Check for deals again.')
  }
  return row
}

/** Fetches one unread page image of a listed, current book for the owner's browser to read. Never stored. */
export async function fetchCouponPage(db: SqlDatabase, fetchImpl: FetchFn, pageUrl: string, now: Date): Promise<Response> {
  await guarded(() => unreadListedPage(db, pageUrl, now))
  const res = await get(fetchImpl, pageUrl, 'image/jpeg, image/png, image/webp')
  const type = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) throw new ApiError(502, 'coupon_not_image', 'The coupon page was not an image.')
  const body = await readCapped(res, MAX_IMAGE_BYTES)
  return new Response(body as Uint8Array<ArrayBuffer>, { status: 200, headers: { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
}

/** Saves what was read from one page, once. Dates and source come from the recorded feed listing. */
export async function saveCouponPage(db: SqlDatabase, req: SavePageRequest, now: Date): Promise<number> {
  return guarded(async () => {
    await unreadListedPage(db, req.pageUrl, now)
    const rows = new Map<string, SavePageRequest['offers'][number]>()
    for (const o of req.offers) for (const n of o.itemNumbers) if (!rows.has(n)) rows.set(n, o)
    const at = now.toISOString()
    // Deals of books that ended long ago are removed with their pages.
    const cutoff = new Date(now.getTime() - 60 * 86_400_000).toISOString().slice(0, 10)
    await db.batch([
      { sql: 'DELETE FROM coupon_deals WHERE page_url IN (SELECT page_url FROM coupon_pages WHERE valid_to < ?)', params: [cutoff] },
      { sql: 'DELETE FROM coupon_pages WHERE valid_to < ?', params: [cutoff] },
      { sql: 'UPDATE coupon_pages SET read_at = ?, offer_count = ? WHERE page_url = ? AND read_at IS NULL', params: [at, rows.size, req.pageUrl] },
      ...[...rows].map(([itemNumber, o]) => ({
        sql: 'INSERT INTO coupon_deals (page_url, item_number, product_text, amount_off_cents, your_cost_cents, purchase_limit) VALUES (?, ?, ?, ?, ?, ?)',
        params: [req.pageUrl, itemNumber, o.productText, o.amountOffCents, o.yourCostCents, o.limit],
      })),
    ])
    return rows.size
  })
}

/** Saved deals that have not ended (current and upcoming). An empty list before the migration. */
export async function listDeals(db: SqlDatabase, now: Date): Promise<Deal[]> {
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10)
  try {
    const rows = await db.all<{
      page_url: string
      post_url: string
      title: string
      item_number: string
      product_text: string
      amount_off_cents: number | null
      your_cost_cents: number | null
      purchase_limit: number | null
      valid_from: string
      valid_to: string
    }>(
      `SELECT d.page_url, p.post_url, p.title, d.item_number, d.product_text, d.amount_off_cents, d.your_cost_cents, d.purchase_limit, p.valid_from, p.valid_to
       FROM coupon_deals d JOIN coupon_pages p ON p.page_url = d.page_url
       WHERE p.read_at IS NOT NULL AND p.valid_to >= ? ORDER BY p.valid_from, d.page_url, d.item_number`,
      [yesterday],
    )
    return rows.map((r) => ({
      pageUrl: r.page_url,
      postUrl: r.post_url,
      title: r.title,
      itemNumber: r.item_number,
      productText: r.product_text,
      amountOffCents: r.amount_off_cents,
      yourCostCents: r.your_cost_cents,
      limit: r.purchase_limit,
      validFrom: r.valid_from,
      validTo: r.valid_to,
    }))
  } catch (error) {
    if (missing(error)) return []
    throw error
  }
}
