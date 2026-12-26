import { describe, expect, it } from 'vitest'
import { parseCouponPage, type OcrLine } from './couponPage'

/** A synthetic OCR line at height y: [x, text] pairs, each word ~10px per character, 20px tall. */
const line = (y: number, ...words: [number, string][]): OcrLine => ({
  words: words.flatMap(([x, text]) => {
    let at = x
    return text.split(' ').map((t) => {
      const w = { text: t, x0: at, y0: y, x1: at + t.length * 10, y1: y + 20 }
      at = w.x1 + 8
      return w
    })
  }),
})

/** Two coupon columns (x=20 and x=420) on an 800px-wide page; all text is made up. */
const page: OcrLine[] = [
  line(30, [20, 'SAVE $5'], [420, 'SAVE $3.40']),
  line(80, [20, 'Synthetic Brand Trail Mix'], [420, 'Sample Co Sparkling Water']),
  line(110, [20, 'Variety pack, 30 ct'], [420, '$4 OFF Lemon AND/OR'], [700, 'filler-to-make-width']),
  line(140, [420, '$6 OFF Lime']),
  line(170, [20, 'Item 1111111 LIMIT 5'], [420, 'Item 2222221, 2222222,']),
  line(195, [420, '2222223 LIMIT 2 EACH']),
  line(260, [100, 'Warehouse Price $19.99'], [520, 'NO LIMIT 36 oz']),
  line(290, [100, 'Instant Savings -5.00']),
  line(320, [100, 'YOUR COST $14.99*']),
  // Second row of coupons.
  line(420, [20, '$7 OFF Example Vitamins'], [420, 'Demo Paper Towels']),
  line(450, [20, 'Item 3333333'], [420, 'Item 4444444 NO LIMIT 12 ct']),
]

describe('parseCouponPage', () => {
  const offers = parseCouponPage(page)
  const byFirst = (n: string) => offers.find((o) => o.itemNumbers[0] === n)!

  it('finds each coupon by its item numbers, including ones continued on the next line', () => {
    expect(offers.map((o) => o.itemNumbers)).toEqual([['1111111'], ['2222221', '2222222', '2222223'], ['3333333'], ['4444444']])
  })

  it('takes the amount and sale price from the price box near the item numbers', () => {
    expect(byFirst('1111111')).toMatchObject({ amountOffCents: 500, offersCents: [500], amountSource: 'price-box', yourCostCents: 1499, limit: 5 })
  })

  it('lists several "$N OFF" amounts on one coupon without attaching any to its items', () => {
    expect(byFirst('2222221')).toMatchObject({ amountOffCents: null, offersCents: [600, 400], amountSource: 'offer-line', yourCostCents: null, limit: 2 })
  })

  it('uses a single "$N OFF" line, and never the big "SAVE $N" banner', () => {
    expect(byFirst('3333333')).toMatchObject({ amountOffCents: 700, amountSource: 'offer-line' })
    // Only a banner ("SAVE $3.40" is often misread): no amount.
    expect(byFirst('4444444')).toMatchObject({ amountOffCents: null, offersCents: [], amountSource: null, yourCostCents: null })
  })

  it('does not read "NO LIMIT 36 oz" or "NO LIMIT 12 ct" as a limit', () => {
    expect(byFirst('4444444').limit).toBeNull()
    expect(byFirst('2222221').limit).toBe(2) // its own LIMIT, not the NO LIMIT below
  })

  it('keeps product words from the coupon, not from its neighbour', () => {
    expect(byFirst('1111111').productText).toContain('Trail Mix')
    expect(byFirst('1111111').productText).not.toContain('Sparkling')
    expect(byFirst('3333333').productText).toContain('Example Vitamins')
  })

  it('gives the same result for the page enlarged 2x', () => {
    const big = page.map((l) => ({ words: l.words.map((w) => ({ text: w.text, x0: w.x0 * 2, y0: w.y0 * 2, x1: w.x1 * 2, y1: w.y1 * 2 })) }))
    const strip = (o: ReturnType<typeof parseCouponPage>) => o.map((x) => ({ ...x, box: null }))
    expect(strip(parseCouponPage(big))).toEqual(strip(offers))
  })

  it('returns nothing for a page without item numbers ("Item numbers vary")', () => {
    expect(parseCouponPage([line(20, [20, '$5 OFF Something']), line(60, [20, 'Item numbers vary'])])).toEqual([])
    expect(parseCouponPage([])).toEqual([])
  })
})
