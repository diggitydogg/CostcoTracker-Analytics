// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { addDays, checkPriceAdjustment, parsePrice, visiblePrices, type AdjustmentLine } from './priceAdjustment'

const line = (lineId: string, date: string | null, unitPriceCents: number | null, extra: Partial<AdjustmentLine> = {}): AdjustmentLine => ({
  lineId,
  itemNumber: '9400001',
  description: 'SYN OLIVE OIL 2L',
  date,
  sourceType: 'warehouse',
  warehouse: 'SYNTHETIC NORTH',
  quantity: 1,
  unitPriceCents,
  ...extra,
})
const TODAY = '2026-12-26'

describe('price-adjustment check (mirrors the iOS shelf-price match)', () => {
  it('qualifies a purchase within 30 days that cost more, with savings × quantity', () => {
    const [c] = checkPriceAdjustment({ itemNumber: '9400001', priceNowCents: 1299, limit: null }, [line('a', '2026-12-10', 1699, { quantity: 2 })], TODAY)
    expect(c).toMatchObject({ qualifies: true, reason: null, savingsCents: 800, qualifyingQuantity: 2, withinWindow: true, deadline: '2027-01-09', daysLeft: 15 })
  })

  it('applies the window inclusively: exactly 30 days ago qualifies, 31 does not', () => {
    const checks = checkPriceAdjustment(
      { itemNumber: '9400001', priceNowCents: 1000, limit: null },
      [line('in', addDays(TODAY, -30), 1500), line('out', addDays(TODAY, -31), 1500), line('future', addDays(TODAY, 1), 1500)],
      TODAY,
    )
    expect(checks.map((c) => [c.line.lineId, c.qualifies, c.reason, c.daysLeft])).toEqual([
      ['future', false, 'outside-window', 32],
      ['in', true, null, 1],
      ['out', false, 'outside-window', 0],
    ])
  })

  it('explains every purchase that does not qualify, and never guesses a unit price', () => {
    const checks = checkPriceAdjustment(
      { itemNumber: '9400001', priceNowCents: 1299, limit: null },
      [
        line('cheaper', '2026-12-20', 1199),
        line('same', '2026-12-19', 1299),
        line('online', '2026-12-18', 1699, { sourceType: 'online', warehouse: 'Online Order' }),
        line('undated', null, 1699),
        line('noprice', '2026-12-17', null),
      ],
      TODAY,
    )
    expect(Object.fromEntries(checks.map((c) => [c.line.lineId, c.reason]))).toEqual({
      cheaper: 'no-savings',
      same: 'no-savings',
      online: 'online-order',
      undated: 'undated',
      noprice: 'no-unit-price',
    })
    expect(checks.every((c) => c.savingsCents === 0 || !c.qualifies)).toBe(true)
  })

  it('matches item numbers ignoring leading zeros, and only that item', () => {
    const checks = checkPriceAdjustment({ itemNumber: '0012345', priceNowCents: 500, limit: null }, [line('a', '2026-12-20', 900, { itemNumber: '12345' }), line('b', '2026-12-20', 900, { itemNumber: '123456' })], TODAY)
    expect(checks.map((c) => c.line.lineId)).toEqual(['a'])
  })

  it('a purchase limit caps qualifying units across purchases, newest first', () => {
    const checks = checkPriceAdjustment(
      { itemNumber: '9400001', priceNowCents: 1000, limit: 3 },
      [line('old', '2026-12-05', 1500, { quantity: 2 }), line('new', '2026-12-20', 1500, { quantity: 2 }), line('older', '2026-12-01', 1500)],
      TODAY,
    )
    expect(checks.map((c) => [c.line.lineId, c.qualifyingQuantity, c.savingsCents, c.reason])).toEqual([
      ['new', 2, 1000, null],
      ['old', 1, 500, null],
      ['older', 0, 0, 'over-limit'],
    ])
  })
})

describe('prices on a tag or typed', () => {
  it('reads prices from OCR text, largest first, without inventing any', () => {
    expect(visiblePrices(['KS OLIVE OIL 2L', '$12.99', '$0.19 / fl oz', 'Item 9400001', 'INSTANT SAVINGS $4.00', '1,299.99'])).toEqual([129999, 1299, 400, 19])
    expect(visiblePrices(['ITEM 9400001', 'BEST BY 2027'])).toEqual([])
  })

  it('parses typed prices', () => {
    expect(parsePrice('12.99')).toBe(1299)
    expect(parsePrice('$12')).toBe(1200)
    expect(parsePrice('12,9')).toBe(1290)
    expect(parsePrice('abc')).toBeNull()
    expect(parsePrice('0')).toBeNull()
  })
})
