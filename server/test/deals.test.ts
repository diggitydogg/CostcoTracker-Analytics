// @vitest-environment node
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { COUPON_FEED_URL, COUPON_USER_AGENT } from '../../src/analytics/deals/couponFeed'
import { applyMigrationSql, nodeSqliteDatabase } from '../adapters/nodeSqlite'
import type { FetchFn } from '../deals'
import { createHarness } from './harness'

const U = 'https://www.costcoinsider.com/wp-content/uploads/2026/10'
const PAGE1 = `${U}/Example-Book-Page-1.jpg`
const PAGE2 = `${U}/Example-Book-Page-2.jpg`
const POST = 'https://www.costcoinsider.com/example-november-2026-coupon-book/'

/** A synthetic feed: one current book (the harness date is 2026-10-31) and one that has ended. */
const FEED = `<rss><channel>
<item><title>Example November 2026 Coupon Book</title><link>${POST}</link><pubDate>Mon, 12 Oct 2026 12:00:00 +0000</pubDate>
<content:encoded><![CDATA[<p>This months coupons will run from October 19th through November 15th.</p><img src="${PAGE1}"/><img src="${PAGE2}"/>]]></content:encoded></item>
<item><title>Example October 5th 2026 Coupons</title><link>https://www.costcoinsider.com/example-old/</link><pubDate>Mon, 05 Oct 2026 12:00:00 +0000</pubDate>
<content:encoded><![CDATA[<p>run from October 5th through October 11th.</p><img src="${U}/Old-Page-1.jpg"/>]]></content:encoded></item>
</channel></rss>`

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9])

/** A fake costcoinsider.com that records every request. */
function fakeSite() {
  const requests: { url: string; init: RequestInit | undefined }[] = []
  const fetch: FetchFn = async (url, init) => {
    requests.push({ url, init })
    if (url === COUPON_FEED_URL) return new Response(FEED, { headers: { 'content-type': 'application/rss+xml' } })
    if (url.startsWith(U)) return new Response(JPEG, { headers: { 'content-type': 'image/jpeg' } })
    return new Response('not found', { status: 404 })
  }
  return { fetch, requests }
}

const offer = (itemNumbers: string[], over: Record<string, unknown> = {}) => ({ itemNumbers, productText: 'Synthetic product', amountOffCents: 300, yourCostCents: null, limit: null, ...over })

describe('coupon-book deals', () => {
  it('lists current books with one honest feed request: no cookies, no user data', async () => {
    const site = fakeSite()
    const h = createHarness({ couponFetch: site.fetch })
    const cookie = await h.login()
    const res = await h.call('GET', '/api/deals/books', { cookie })
    expect(res.status).toBe(200)
    expect(res.body.books).toEqual([
      {
        postUrl: POST,
        title: 'Example November 2026 Coupon Book',
        kind: 'book',
        validFrom: '2026-10-19',
        validTo: '2026-11-15',
        pages: [
          { url: PAGE1, read: false },
          { url: PAGE2, read: false },
        ],
      },
    ])
    expect(site.requests).toHaveLength(1)
    const { url, init } = site.requests[0]!
    expect(url).toBe(COUPON_FEED_URL)
    expect(init?.headers).toEqual({ 'user-agent': COUPON_USER_AGENT, accept: expect.any(String) })
    expect(init?.credentials).toBe('omit')
    expect(init?.referrerPolicy).toBe('no-referrer')
    expect(init?.redirect).toBe('manual')
    expect(init?.body).toBeUndefined()
  })

  it('fetches a listed page once for reading, saves only its deal facts, and never fetches it again', async () => {
    const site = fakeSite()
    const h = createHarness({ couponFetch: site.fetch })
    const cookie = await h.login()
    await h.call('GET', '/api/deals/books', { cookie })

    const image = await h.call('GET', `/api/deals/page-image?url=${encodeURIComponent(PAGE1)}`, { cookie })
    expect(image.status).toBe(200)
    expect(image.headers.get('content-type')).toBe('image/jpeg')
    expect(image.headers.get('cache-control')).toBe('no-store')
    expect(image.body).toEqual(JPEG)
    expect(site.requests.map((r) => r.url)).toEqual([COUPON_FEED_URL, PAGE1]) // no second feed request

    const saved = await h.call('POST', '/api/deals/pages', {
      cookie,
      body: { pageUrl: PAGE1, offers: [offer(['1000001', '1000002'], { limit: 2 }), offer(['1000003'], { amountOffCents: null, yourCostCents: 1499 })] },
    })
    expect(saved.status).toBe(200)
    expect(saved.body.saved).toBe(3)
    expect(saved.body.deals).toEqual([
      expect.objectContaining({ itemNumber: '1000001', pageUrl: PAGE1, postUrl: POST, title: 'Example November 2026 Coupon Book', amountOffCents: 300, limit: 2, validFrom: '2026-10-19', validTo: '2026-11-15' }),
      expect.objectContaining({ itemNumber: '1000002', amountOffCents: 300 }),
      expect.objectContaining({ itemNumber: '1000003', amountOffCents: null, yourCostCents: 1499 }),
    ])
    // Nothing but the facts is stored: no image, no OCR text.
    expect(Object.keys(h.db.raw.prepare('SELECT * FROM coupon_deals LIMIT 1').get() as object).sort()).toEqual(
      ['amount_off_cents', 'item_number', 'page_url', 'product_text', 'purchase_limit', 'your_cost_cents'].sort(),
    )

    // A read page is never fetched or saved again.
    const again = await h.call('GET', `/api/deals/page-image?url=${encodeURIComponent(PAGE1)}`, { cookie })
    expect(again.status).toBe(409)
    expect((await h.call('POST', '/api/deals/pages', { cookie, body: { pageUrl: PAGE1, offers: [] } })).status).toBe(409)
    expect(site.requests.filter((r) => r.url === PAGE1)).toHaveLength(1)
    expect((await h.call('GET', '/api/deals/books', { cookie })).body.books[0].pages).toEqual([
      { url: PAGE1, read: true },
      { url: PAGE2, read: false },
    ])
    expect((await h.call('GET', '/api/deals', { cookie })).body.deals).toHaveLength(3)
  })

  it('is not an open proxy: only pages of a book the owner just listed, on the site, are fetched', async () => {
    const site = fakeSite()
    const h = createHarness({ couponFetch: site.fetch })
    const cookie = await h.login()
    const get = (u: string) => h.call('GET', `/api/deals/page-image?url=${encodeURIComponent(u)}`, { cookie })
    expect((await get(PAGE1)).status).toBe(404) // not listed yet
    await h.call('GET', '/api/deals/books', { cookie })
    expect((await get('https://example.com/a.jpg')).status).toBe(400)
    expect((await get(`${U}/Old-Page-1.jpg`)).status).toBe(404) // ended book: never listed
    expect((await get(`${U}/Unlisted.jpg`)).status).toBe(404)
    // The listing expires.
    h.clock.now = new Date(h.clock.now.getTime() + 3 * 86_400_000)
    expect((await get(PAGE1)).status).toBe(404)
    expect(site.requests.map((r) => r.url)).toEqual([COUPON_FEED_URL])
    // Saving needs a listed, unread page too, and strict input.
    expect((await h.call('POST', '/api/deals/pages', { cookie, body: { pageUrl: `${U}/Unlisted.jpg`, offers: [] } })).status).toBe(404)
    expect((await h.call('POST', '/api/deals/pages', { cookie, body: { pageUrl: PAGE1, offers: [], validFrom: '2026-01-01' } })).status).toBe(400)
  })

  it('is owner-only, except that the iPhone may read saved deals', async () => {
    const h = createHarness({ couponFetch: fakeSite().fetch })
    expect((await h.call('GET', '/api/deals/books')).status).toBe(401)
    expect((await h.call('GET', '/api/deals')).status).toBe(401)
    const { deviceToken } = await h.enroll()
    expect((await h.call('GET', '/api/deals/books', { bearer: deviceToken })).status).toBe(403)
    expect((await h.call('GET', `/api/deals/page-image?url=${encodeURIComponent(PAGE1)}`, { bearer: deviceToken })).status).toBe(403)
    expect((await h.call('POST', '/api/deals/pages', { bearer: deviceToken, body: { pageUrl: PAGE1, offers: [] } })).status).toBe(403)
    // The iPhone may read the saved deals, for checks in the store.
    const deals = await h.call('GET', '/api/deals', { bearer: deviceToken })
    expect(deals.status).toBe(200)
    expect(deals.body).toEqual({ deals: [] })
  })

  it('reports the site being unreachable without saving anything', async () => {
    const h = createHarness({ couponFetch: async () => new Response('busy', { status: 503 }) })
    const cookie = await h.login()
    const res = await h.call('GET', '/api/deals/books', { cookie })
    expect(res.status).toBe(502)
    expect(res.body.error.code).toBe('coupon_site_unavailable')
    // A redirect (e.g. to another site) is refused, not followed.
    const moved = createHarness({ couponFetch: async () => new Response(null, { status: 302, headers: { location: 'https://example.com/' } }) })
    expect((await moved.call('GET', '/api/deals/books', { cookie: await moved.login() })).status).toBe(502)
  })

  it('migration 0004 keeps tracked opportunities and allows coupon prices', () => {
    const dir = fileURLToPath(new URL('../../migrations/', import.meta.url))
    const sql = (f: string) => readFileSync(`${dir}${f}`, 'utf8')
    const db = nodeSqliteDatabase()
    applyMigrationSql(db, [sql('0001_initial.sql'), sql('0002_product_identities.sql'), sql('0003_price_adjustment_opportunities.sql')])
    const insert = `INSERT INTO price_adjustment_opportunities (line_id, item_number, description, purchase_date, source_type, warehouse, quantity, paid_unit_cents, price_now_cents, price_source, purchase_limit, qualifying_quantity, savings_cents, deadline, status, created_at, updated_at, resolved_at)
      VALUES (?, '1', 'SYN', '2026-10-01', 'warehouse', NULL, 1, 1000, 800, ?, NULL, 1, 200, '2026-10-31', 'open', 't', 't', NULL)`
    db.raw.prepare(insert).run('L1', 'photo')
    expect(() => db.raw.prepare(insert).run('L2', 'coupon')).toThrow()
    applyMigrationSql(db, [sql('0004_coupon_deals.sql')])
    db.raw.prepare(insert).run('L2', 'coupon')
    expect(db.raw.prepare('SELECT line_id, price_source FROM price_adjustment_opportunities ORDER BY line_id').all()).toEqual([
      { line_id: 'L1', price_source: 'photo' },
      { line_id: 'L2', price_source: 'coupon' },
    ])
  })
})
