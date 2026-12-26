// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { addDays } from '../../src/analytics/adjustments/priceAdjustment'
import { createHarness, type Harness } from './harness'

const TODAY = '2026-10-31' // the harness clock's date

/** A synthetic purchase line of item `item`, `daysAgo` days before today. */
function purchase(h: Harness, id: string, item: string, daysAgo: number, unitPriceCents: number | null, opts: { quantity?: number; source?: 'warehouse' | 'online' } = {}) {
  const receipt = `r_${id}`
  const source = opts.source ?? 'warehouse'
  h.db.raw
    .prepare(
      `INSERT INTO receipts (id, source_type, identifier_kind, purchase_date, warehouse, bundle_hash, first_seen_run_id, last_changed_run_id, change_seq, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'h', 'run', 'run', 1, ?, ?)`,
    )
    .run(receipt, source, source === 'online' ? 'onlineOrderKey' : 'synthesizedWarehouseKey', addDays(TODAY, -daysAgo), source === 'online' ? 'Online Order' : 'SYNTHETIC NORTH', TODAY, TODAY)
  const qty = opts.quantity ?? 1
  h.db.raw
    .prepare('INSERT INTO items (id, receipt_id, item_number, description, quantity, line_total_cents, unit_price_cents) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, receipt, item, 'SYN OLIVE OIL 2L', qty, Math.round((unitPriceCents ?? 1000) * qty), unitPriceCents)
}

const deal = (over: Record<string, unknown> = {}) => ({ itemNumber: '9400001', priceNowCents: 1299, limit: null, source: 'photo', today: TODAY, ...over })

describe('tracked price-adjustment opportunities', () => {
  it('tracks only qualifying purchases, with amounts computed by the server from D1', async () => {
    const h = createHarness()
    purchase(h, 'L1', '9400001', 3, 1699, { quantity: 2 })
    purchase(h, 'L2', '9400001', 31, 1699) // outside the window
    purchase(h, 'L3', '9400001', 5, 1199) // paid less
    purchase(h, 'L4', '9400001', 4, 1699, { source: 'online' }) // online order
    purchase(h, 'L5', '9400002', 2, 1699) // another item
    const cookie = await h.login()
    const res = await h.call('POST', '/api/adjustments/opportunities', { cookie, body: deal() })
    expect(res.status).toBe(200)
    expect(res.body.tracked).toEqual([
      expect.objectContaining({ lineId: 'L1', paidUnitCents: 1699, priceNowCents: 1299, qualifyingQuantity: 2, savingsCents: 800, deadline: '2026-11-27', status: 'open', priceSource: 'photo' }),
    ])
    expect((await h.call('GET', '/api/adjustments/opportunities', { cookie })).body.opportunities).toHaveLength(1)
  })

  it('a lower price later improves an open opportunity; claimed and dismissed ones are never changed', async () => {
    const h = createHarness()
    purchase(h, 'L1', '9400001', 3, 1699)
    purchase(h, 'L2', '9400001', 6, 1699)
    const cookie = await h.login()
    await h.call('POST', '/api/adjustments/opportunities', { cookie, body: deal() })
    expect((await h.call('PATCH', '/api/adjustments/opportunities/L2', { cookie, body: { status: 'claimed' } })).body.opportunity).toMatchObject({ status: 'claimed', resolvedAt: expect.any(String) })
    await h.call('POST', '/api/adjustments/opportunities', { cookie, body: deal({ priceNowCents: 999, source: 'typed' }) })
    const all = (await h.call('GET', '/api/adjustments/opportunities', { cookie })).body.opportunities as { lineId: string; savingsCents: number; status: string }[]
    expect(all.find((o) => o.lineId === 'L1')).toMatchObject({ savingsCents: 700, status: 'open' })
    expect(all.find((o) => o.lineId === 'L2')).toMatchObject({ savingsCents: 400, status: 'claimed' })
    // A higher price never lowers an open estimate.
    await h.call('POST', '/api/adjustments/opportunities', { cookie, body: deal({ priceNowCents: 1499 }) })
    expect(((await h.call('GET', '/api/adjustments/opportunities', { cookie })).body.opportunities as { lineId: string; savingsCents: number }[]).find((o) => o.lineId === 'L1')!.savingsCents).toBe(700)
    // Reopen and dismiss.
    expect((await h.call('PATCH', '/api/adjustments/opportunities/L2', { cookie, body: { status: 'open' } })).body.opportunity).toMatchObject({ status: 'open', resolvedAt: null })
    expect((await h.call('PATCH', '/api/adjustments/opportunities/L1', { cookie, body: { status: 'dismissed' } })).body.opportunity.status).toBe('dismissed')
    expect((await h.call('PATCH', '/api/adjustments/opportunities/nope', { cookie, body: { status: 'claimed' } })).status).toBe(404)
  })

  it('honors a purchase limit across purchases, newest first', async () => {
    const h = createHarness()
    purchase(h, 'NEW', '9400001', 2, 1500, { quantity: 2 })
    purchase(h, 'OLD', '9400001', 9, 1500, { quantity: 2 })
    const cookie = await h.login()
    const res = await h.call('POST', '/api/adjustments/opportunities', { cookie, body: deal({ priceNowCents: 1000, limit: 3 }) })
    expect(res.body.tracked.map((o: { lineId: string; qualifyingQuantity: number; savingsCents: number }) => [o.lineId, o.qualifyingQuantity, o.savingsCents])).toEqual([
      ['NEW', 2, 1000],
      ['OLD', 1, 500],
    ])
  })

  it('is strict: no client amounts, a plausible date only, owner-only and same-origin', async () => {
    const h = createHarness()
    purchase(h, 'L1', '9400001', 3, 1699)
    expect((await h.call('POST', '/api/adjustments/opportunities', { body: deal() })).status).toBe(401)
    const cookie = await h.login()
    for (const body of [deal({ savingsCents: 99999 }), deal({ lineIds: ['L1'] }), deal({ priceNowCents: 0 }), deal({ today: '2026-09-01' }), deal({ source: 'scraped' }), deal({ itemNumber: '../x' })]) {
      expect((await h.call('POST', '/api/adjustments/opportunities', { cookie, body })).status, JSON.stringify(body)).toBe(400)
    }
    expect((await h.call('POST', '/api/adjustments/opportunities', { cookie, body: deal(), origin: 'https://evil.example' })).status).toBe(403)
    expect((await h.call('PATCH', '/api/adjustments/opportunities/L1', { cookie, body: { status: 'paid' } })).status).toBe(400)
    // A day either side is accepted (time zones).
    expect((await h.call('POST', '/api/adjustments/opportunities', { cookie, body: deal({ today: addDays(TODAY, 1) }) })).status).toBe(200)
  })

  it('the database refuses an opportunity without savings, and works before the migration only as an empty list', async () => {
    const h = createHarness()
    expect(() =>
      h.db.raw
        .prepare(
          `INSERT INTO price_adjustment_opportunities (line_id, item_number, description, purchase_date, source_type, quantity, paid_unit_cents, price_now_cents, price_source, qualifying_quantity, savings_cents, deadline, status, created_at, updated_at)
           VALUES ('x', '1', 'd', '2026-10-01', 'warehouse', 1, 1000, 1200, 'typed', 1, 0, '2026-10-31', 'open', 'a', 'a')`,
        )
        .run(),
    ).toThrow(/CHECK constraint/)
    purchase(h, 'L1', '9400001', 3, 1699)
    h.db.raw.exec('DROP TABLE price_adjustment_opportunities')
    const cookie = await h.login()
    expect((await h.call('GET', '/api/adjustments/opportunities', { cookie })).body).toEqual({ opportunities: [] })
    expect(await h.call('POST', '/api/adjustments/opportunities', { cookie, body: deal() })).toMatchObject({ status: 503, body: { error: { code: 'adjustments_not_configured' } } })
  })
})
