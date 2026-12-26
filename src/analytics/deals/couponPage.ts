/**
 * Reads coupon offers off one coupon-book page from OCR words with positions.
 * Pure and deterministic. The OCR itself runs in the owner's browser.
 *
 * A coupon-book page is a grid of coupons. Each coupon is left-aligned text in
 * its own column:
 *
 *     $19 OFF  100% Whey Protein Powder      <- offer, above the items
 *     Extreme Milk Chocolate, 5.64 lbs
 *     Item 2088507, 1243880, 1243864         <- item numbers
 *     LIMIT 2 EACH                           <- optional limit
 *
 * OCR lines run across columns, so the page is not read line by line. Every
 * "Item …" group is paired by position with what belongs to its coupon:
 * - "$N OFF" lines and a "SAVE $N" banner above it, in the same column, up to
 *   the coupon above it;
 * - the price box near it ("Instant Savings -6.00", "YOUR COST $12.99");
 * - a "LIMIT n" beside or just below it.
 *
 * Distances are proportional to the page width, so any image size works (the
 * app reads pages enlarged 2x).
 *
 * Nothing is guessed:
 * - an amount is set only when the coupon shows exactly one distinct amount;
 * - with several ("$5 OFF Pre-Workout AND/OR $19 OFF Whey"), the amounts are
 *   listed but none is attached to the items;
 * - a coupon whose items say "Item numbers vary" has no item numbers and is
 *   not returned;
 * - the big "SAVE $N" banner is never read: its cents are printed small and
 *   raised, and OCR reads it wrong both ways ("$4.40" as "$41", "$150" as
 *   "$1"). A coupon with only a banner has no amount; the owner sees the page.
 */

export type OcrWord = { text: string; x0: number; y0: number; x1: number; y1: number }
export type OcrLine = { words: OcrWord[] }

export type CouponOffer = {
  /** Costco item numbers printed on the coupon (4–7 digits), in order. */
  itemNumbers: string[]
  /** The amount off, only when the coupon shows exactly one distinct amount. */
  amountOffCents: number | null
  /** Every distinct amount off read on the coupon, largest first. */
  offersCents: number[]
  /** Where the amounts were read: the price box ("Instant Savings -6.00") or "$N OFF" lines. */
  amountSource: 'price-box' | 'offer-line' | null
  /** The coupon's sale price ("YOUR COST $12.99"), only when exactly one was read. */
  yourCostCents: number | null
  /** A "LIMIT n" printed with the items, if any. */
  limit: number | null
  /** Product words read on the coupon (display only; OCR text, may be imperfect). */
  productText: string
  /** Where the item numbers are on the page, in image pixels. */
  box: { x0: number; y0: number; x1: number; y1: number }
}

type Located = { x0: number; y0: number; y1: number }
type Marker<T> = Located & { value: T }
type Group = Located & { x1: number; numbers: string[]; line: number }

const ITEM_WORD = /^[il1|]?tem[s]?[:#]?$/i
const NUMBER = /^#?(\d{4,7})([,.;]?)$/
const DOLLARS = /^\$(\d{1,3})(?:[.,](\d{2}))?$/
const OFF = /^OFF\b/i
const MONEY = /^[-~—–]*\$?(\d{1,4})[.,](\d{2})[*"”']?$/

/** Distances, as fractions of an 800-pixel-wide page (scaled to the real width). */
const COLUMN_LEFT = 90
const COLUMN_RIGHT = 110
/** A coupon's offer is at most this far above its item numbers. */
const MAX_OFFER_GAP = 460
/** A price box is to the right of or below the item numbers. */
const BOX_LEFT = 70
const BOX_RIGHT = 360
const BOX_BELOW = 330

const clean = (t: string) => t.trim().replace(/^[‘'"“”(|[]+|[’'"“”)|\]]+$/g, '')

export function parseCouponPage(lines: readonly OcrLine[]): CouponOffer[] {
  const rows = lines.map((l) => l.words.map((w) => ({ ...w, text: clean(w.text) })).filter((w) => w.text !== ''))
  const width = Math.max(1, ...rows.flat().map((w) => w.x1))
  const k = width / 800

  // 1. Item-number groups: "Item 123456, 234567" (continuing onto the next line after a trailing comma).
  const groups: Group[] = []
  rows.forEach((words, li) => {
    words.forEach((w, wi) => {
      if (!ITEM_WORD.test(w.text)) return
      const numbers: string[] = []
      let last: OcrWord = w
      let trailingComma = false
      for (const n of words.slice(wi + 1)) {
        const m = NUMBER.exec(n.text)
        if (!m) break
        numbers.push(m[1]!)
        last = n
        trailingComma = m[2] === ','
        if (!trailingComma) break
      }
      if (numbers.length === 0) return
      // Continuation lines start in the same column, just below.
      let y = last.y1
      for (let next = li + 1; trailingComma && next < rows.length && next <= li + 3; next++) {
        const start = rows[next]!.findIndex((n) => n.x0 >= w.x0 - 30 * k && n.x0 <= w.x0 + 60 * k && n.y0 >= y - 4 * k && n.y0 <= y + (w.y1 - w.y0) * 1.8)
        if (start === -1) continue
        trailingComma = false
        for (const n of rows[next]!.slice(start)) {
          const m = NUMBER.exec(n.text)
          if (!m) break
          numbers.push(m[1]!)
          last = n
          trailingComma = m[2] === ','
          if (!trailingComma) break
        }
        y = last.y1
      }
      groups.push({ x0: w.x0, y0: w.y0, x1: Math.max(w.x1, last.x1), y1: Math.max(w.y1, last.y1), numbers: [...new Set(numbers)], line: li })
    })
  })

  // 2. Markers.
  const offers: Marker<number>[] = []
  const instant: Marker<number>[] = []
  const costs: Marker<number>[] = []
  const limits: Marker<number>[] = []
  const at = (w: OcrWord, value: number): Marker<number> => ({ x0: w.x0, y0: w.y0, y1: w.y1, value })
  const money = (m: RegExpExecArray) => Number(m[1]) * 100 + Number(m[2])
  for (const words of rows) {
    words.forEach((w, i) => {
      const next = words[i + 1]
      const after = words.slice(i + 1, i + 3)
      const d = DOLLARS.exec(w.text)
      // "$19 OFF"
      if (d && next && OFF.test(next.text)) offers.push(at(w, Number(d[1]) * 100 + (d[2] ? Number(d[2]) : 0)))
      // "Instant Savings -6.00" (the minus sign may be read as its own word)
      if (/^savings$/i.test(w.text) && i > 0 && /^instant$/i.test(words[i - 1]!.text)) {
        for (const a of after) {
          const m = MONEY.exec(a.text)
          if (m) {
            instant.push(at(words[i - 1]!, money(m)))
            break
          }
        }
      }
      // "YOUR COST $12.99" (sometimes read as one word, "YOURCOST")
      if ((/^COST$/i.test(w.text) && i > 0 && /^YOUR$/i.test(words[i - 1]!.text)) || /^YOURCOST$/i.test(w.text)) {
        for (const a of after) {
          const m = MONEY.exec(a.text)
          if (m) {
            costs.push(at(/^COST$/i.test(w.text) ? words[i - 1]! : w, money(m)))
            break
          }
        }
      }
      // "LIMIT 2", but not "NO LIMIT 36 oz"
      const unit = words[i + 2]?.text ?? ''
      const negated = i > 0 && /^NO$/i.test(words[i - 1]!.text)
      if (/^LIMIT$/i.test(w.text) && !negated && next && /^\d{1,2}$/.test(next.text) && !/^(?:[o0]z|ct|lbs?|fl|pk|count)\b/i.test(unit)) limits.push(at(w, Number(next.text)))
    })
  }

  const inColumn = (g: Group, m: Located) => m.x0 >= g.x0 - COLUMN_LEFT * k && m.x0 <= g.x0 + COLUMN_RIGHT * k
  // A price-box marker belongs to the nearest item group it could belong to.
  const boxOwner = (m: Located): Group | null => {
    let best: Group | null = null
    let bestD = Infinity
    for (const g of groups) {
      if (m.x0 < g.x0 - BOX_LEFT * k || m.x0 > g.x0 + BOX_RIGHT * k) continue
      if (m.y0 < g.y0 - 40 * k || m.y0 > g.y1 + BOX_BELOW * k) continue
      const dist = Math.abs(m.y0 - g.y1) + Math.abs(m.x0 - g.x0) * 0.5
      if (dist < bestD) {
        best = g
        bestD = dist
      }
    }
    return best
  }
  const instantBy = new Map<Group, number[]>()
  const costBy = new Map<Group, number[]>()
  for (const [list, by] of [
    [instant, instantBy],
    [costs, costBy],
  ] as const) {
    for (const m of list) {
      const g = boxOwner(m)
      if (g) by.set(g, [...(by.get(g) ?? []), m.value])
    }
  }

  // 3. Pair each group with what belongs to its coupon.
  // A coupon's text runs from its left edge to where the next coupon column starts.
  const rightEdge = (g: Group) => Math.min(width + 1, ...groups.filter((o) => o.x0 > g.x0 + COLUMN_RIGHT * k).map((o) => o.x0 - 10 * k))
  return groups.map((g) => {
    const right = rightEdge(g)
    const inCoupon = (m: Located) => m.x0 >= g.x0 - COLUMN_LEFT * k && m.x0 < right
    // The coupon above this one in the same column bounds where its offers can be.
    const groupAbove = groups.filter((o) => o !== g && o.y1 < g.y0 && inColumn(g, o)).reduce((top, o) => Math.max(top, o.y1), -Infinity)
    const above = Math.max(groupAbove, g.y0 - MAX_OFFER_GAP * k)
    const mine = offers.filter((o) => inColumn(g, o) && o.y0 < g.y0 && o.y0 > above)
    // The price box's instant savings is the most reliable source; then "$N OFF" lines.
    const boxed = [...new Set(instantBy.get(g) ?? [])]
    const [amounts, amountSource]: [number[], CouponOffer['amountSource']] = boxed.length
      ? [boxed, 'price-box']
      : mine.length
        ? [mine.map((o) => o.value), 'offer-line']
        : [[], null]
    const offersCents = [...new Set(amounts)].sort((a, b) => b - a)
    const yourCost = [...new Set(costBy.get(g) ?? [])]
    const limit = limits
      .filter((l) => inCoupon(l) && l.y0 >= g.y0 - 8 * k && l.y0 <= g.y1 + 70 * k)
      .sort((a, b) => a.y0 - b.y0)[0]?.value ?? null
    const top = mine.length ? Math.min(...mine.map((o) => o.y0)) : Math.max(above, g.y0 - 160 * k)
    const productText = rows
      .flat()
      .filter((w) => inCoupon(w) && w.y0 >= top && w.y1 <= g.y0 + 2 && /^[A-Za-z][A-Za-z®™'’&%.,/-]*$/.test(w.text) && w.text.length > 1 && !/^(OFF|AND\/OR|LIMIT|EACH)$/i.test(w.text))
      .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)
      .map((w) => w.text)
      .join(' ')
      .slice(0, 120)
    return {
      itemNumbers: g.numbers,
      amountOffCents: offersCents.length === 1 ? offersCents[0]! : null,
      offersCents,
      amountSource,
      yourCostCents: yourCost.length === 1 ? yourCost[0]! : null,
      limit,
      productText,
      box: { x0: g.x0, y0: g.y0, x1: g.x1, y1: g.y1 },
    }
  })
}
