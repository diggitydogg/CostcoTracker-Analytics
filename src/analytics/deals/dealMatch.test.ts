import { describe, expect, it } from 'vitest'
import type { AdjustmentLine } from '../adjustments/priceAdjustment'
import { matchDeals } from './dealMatch'
import type { Deal } from './dealProtocol'

const U = 'https://www.costcoinsider.com/wp-content/uploads/2026/12/Book-Page-1.jpg'
const deal = (itemNumber: string, over: Partial<Deal> = {}): Deal => ({
  pageUrl: U,
  postUrl: 'https://www.costcoinsider.com/example-book/',
  title: 'Example Coupon Book',
  itemNumber,
  productText: 'Synthetic product',
  amountOffCents: null,
  yourCostCents: null,
  limit: null,
  validFrom: '2026-12-21',
  validTo: '2027-01-18',
  ...over,
})
let n = 0
const bought = (itemNumber: string, date: string | null, unitPriceCents: number, quantity = 1, sourceType: AdjustmentLine['sourceType'] = 'warehouse'): AdjustmentLine => ({
  lineId: `L${++n}`,
  itemNumber,
  description: `SYN ITEM ${itemNumber}`,
  date,
  sourceType,
  warehouse: 'Synthetic Warehouse',
  quantity,
  unitPriceCents: unitPriceCents,
})

const TODAY = '2026-12-26'

describe('matchDeals', () => {
  it('finds an exact price adjustment from the sale price, capped by the limit', () => {
    const lines = [bought('100001', '2026-12-10', 1999, 3), bought('100001', '2026-10-01', 1999)]
    const { adjustments, buyAgain } = matchDeals([deal('100001', { yourCostCents: 1499, amountOffCents: 500, limit: 2 })], lines, TODAY)
    expect(buyAgain).toEqual([])
    expect(adjustments).toHaveLength(1)
    expect(adjustments[0]).toMatchObject({ itemNumber: '100001', priceNowCents: 1499, priceIsEstimate: false, savingsCents: 1000, purchases: 2 })
    expect(adjustments[0]!.checks.map((c) => c.line.date)).toEqual(['2026-12-10']) // October is outside 30 days
  })

  it('estimates the price from the amount off using only purchases from before the coupon started', () => {
    const lines = [bought('100002', '2026-12-15', 1200), bought('100002', '2026-12-22', 900)] // the later one already had the discount
    const { adjustments } = matchDeals([deal('100002', { amountOffCents: 300 })], lines, TODAY)
    expect(adjustments[0]).toMatchObject({ priceNowCents: 900, priceIsEstimate: true, savingsCents: 300 })
    expect(adjustments[0]!.checks.map((c) => c.line.date)).toEqual(['2026-12-15'])
  })

  it('lists items bought before (or no longer refundable) as buy again, most bought first', () => {
    const lines = [bought('100003', '2026-06-01', 500), bought('100004', '2026-05-01', 700), bought('100004', '2026-07-01', 700), bought('100005', '2026-12-20', 500, 1, 'online')]
    const { adjustments, buyAgain } = matchDeals(
      [deal('100003', { yourCostCents: 400 }), deal('100004'), deal('100005', { yourCostCents: 300 }), deal('999999', { yourCostCents: 100 })],
      lines,
      TODAY,
    )
    expect(adjustments).toEqual([])
    expect(buyAgain.map((m) => [m.itemNumber, m.purchases, m.lastPurchaseDate])).toEqual([
      ['100004', 2, '2026-07-01'],
      ['100005', 1, '2026-12-20'], // online orders do not qualify for adjustments
      ['100003', 1, '2026-06-01'],
    ])
  })

  it('matches item numbers ignoring leading zeros; ignores ended deals; upcoming deals are buy-again only', () => {
    const lines = [bought('0100006', '2026-12-20', 1000), bought('100007', '2026-12-20', 1000)]
    const { adjustments, buyAgain } = matchDeals(
      [deal('100006', { yourCostCents: 800 }), deal('100007', { yourCostCents: 800, validFrom: '2027-01-19', validTo: '2027-02-15' }), deal('100007', { yourCostCents: 1, validTo: '2026-12-20' })],
      lines,
      TODAY,
    )
    expect(adjustments.map((m) => m.itemNumber)).toEqual(['0100006'])
    expect(buyAgain.map((m) => m.itemNumber)).toEqual(['100007'])
  })

  it('never invents a price: no amount and no sale price is buy again', () => {
    const { adjustments, buyAgain } = matchDeals([deal('100008')], [bought('100008', '2026-12-20', 1000)], TODAY)
    expect(adjustments).toEqual([])
    expect(buyAgain[0]).toMatchObject({ priceNowCents: null, savingsCents: 0 })
  })
})
