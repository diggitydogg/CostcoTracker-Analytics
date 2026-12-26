/**
 * Price-adjustment checks: "I see this item at a lower price now — did I pay
 * more for it in the last 30 days?" Pure and deterministic; used by the Scan
 * page (in the browser) and by the server when an opportunity is tracked, so
 * both compute exactly the same thing.
 *
 * The rules mirror the CostcoTracker iOS app's shelf-price match
 * (DBManager.queryMatch), plus the optional per-member purchase limit that
 * costco-adjust (github.com/rmcf1/costco-adjust) honors:
 * - same item number, ignoring leading zeros;
 * - a purchase dated within the last ADJUSTMENT_WINDOW_DAYS days (inclusive);
 * - savings = (recorded net unit price − price now) × quantity, never negative;
 * - an online order does not qualify from a warehouse price (its own rules apply);
 * - a "LIMIT n" caps the qualifying units across purchases (newest first).
 *
 * Terminology (CLAUDE.md): this is an adjustment OPPORTUNITY. A
 * `priceAdjustment` is only a recorded, actual adjustment from the iOS export.
 */

export const ADJUSTMENT_WINDOW_DAYS = 30

/** What the check needs about one purchase line (from the analytics index, or D1 on the server). */
export type AdjustmentLine = {
  lineId: string
  itemNumber: string
  description: string
  /** YYYY-MM-DD, or null when the receipt has no date. */
  date: string | null
  sourceType: 'warehouse' | 'online' | 'synthetic'
  warehouse: string | null
  quantity: number
  /** Net unit price as recorded (after instant savings); null when not recorded. Never derived. */
  unitPriceCents: number | null
}

export type NotQualifiedReason = 'outside-window' | 'online-order' | 'no-savings' | 'undated' | 'no-unit-price' | 'over-limit'

export type AdjustmentCheck = {
  line: AdjustmentLine
  priceNowCents: number
  /** Units that count toward the savings (after any purchase limit). */
  qualifyingQuantity: number
  savingsCents: number
  withinWindow: boolean
  /** Last day of the window (YYYY-MM-DD), when the purchase is dated. */
  deadline: string | null
  /** Days left in the window, counting today; 0 or less when it has passed. */
  daysLeft: number | null
  qualifies: boolean
  reason: NotQualifiedReason | null
}

export type PriceDeal = {
  itemNumber: string
  /** The price now, in cents (the final price on the sign or tag). */
  priceNowCents: number
  /** Optional per-member purchase limit ("LIMIT 2"). */
  limit: number | null
}

const DAY = 86_400_000
const dayOf = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))) / DAY
const isoOf = (day: number) => new Date(day * DAY).toISOString().slice(0, 10)
const sameItem = (a: string, b: string) => a === b || a.replace(/^0+/, '') === b.replace(/^0+/, '')

/** Adds days to a YYYY-MM-DD date. */
export const addDays = (iso: string, days: number) => isoOf(dayOf(iso) + days)

/**
 * Checks every purchase of the deal's item against the price now, as of
 * `today` (YYYY-MM-DD, the owner's local date). Returns all purchases of the
 * item, newest first, each saying whether it qualifies and why not.
 */
export function checkPriceAdjustment(deal: PriceDeal, lines: readonly AdjustmentLine[], today: string): AdjustmentCheck[] {
  const t = dayOf(today)
  const mine = lines
    .filter((l) => sameItem(l.itemNumber, deal.itemNumber))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || a.lineId.localeCompare(b.lineId))
  let limitLeft = deal.limit ?? Number.POSITIVE_INFINITY
  return mine.map((line) => {
    const d = line.date ? dayOf(line.date) : null
    const withinWindow = d !== null && d >= t - ADJUSTMENT_WINDOW_DAYS && d <= t
    const deadline = line.date ? addDays(line.date, ADJUSTMENT_WINDOW_DAYS) : null
    const daysLeft = d !== null ? d + ADJUSTMENT_WINDOW_DAYS - t + 1 : null
    const perUnit = line.unitPriceCents !== null ? Math.max(0, line.unitPriceCents - deal.priceNowCents) : 0
    let reason: NotQualifiedReason | null = null
    if (line.date === null) reason = 'undated'
    else if (line.unitPriceCents === null || line.unitPriceCents <= 0) reason = 'no-unit-price'
    else if (!withinWindow) reason = 'outside-window'
    else if (perUnit <= 0) reason = 'no-savings'
    else if (line.sourceType === 'online') reason = 'online-order'
    else if (limitLeft <= 0) reason = 'over-limit'
    const qualifies = reason === null
    const qualifyingQuantity = qualifies ? Math.min(line.quantity, limitLeft) : 0
    if (qualifies) limitLeft -= qualifyingQuantity
    return {
      line,
      priceNowCents: deal.priceNowCents,
      qualifyingQuantity,
      savingsCents: Math.round(perUnit * qualifyingQuantity),
      withinWindow,
      deadline,
      daysLeft,
      qualifies,
      reason,
    }
  })
}

export const REASON_TEXT: Record<NotQualifiedReason, string> = {
  'outside-window': `bought more than ${ADJUSTMENT_WINDOW_DAYS} days ago`,
  'online-order': 'online order — a warehouse price does not apply; check costco.com',
  'no-savings': 'you paid this price or less',
  undated: 'the receipt has no date',
  'no-unit-price': 'unit price not recorded on this line',
  'over-limit': 'over the purchase limit',
}

/**
 * Prices visible in some text (a shelf tag or sale sign read on the device):
 * "$12.99", "12.99", "1,299.99". Distinct, largest first (the price on a tag is
 * usually its largest number; unit prices like "$0.43 / oz" come after).
 * Never guessed: the owner picks or types the price now.
 */
export function visiblePrices(lines: readonly string[]): number[] {
  const out = new Set<number>()
  for (const line of lines) {
    for (const m of line.matchAll(/(?<![\d.,])\$?\s?(\d{1,3}(?:,\d{3})*|\d+)[.,](\d{2})(?![\d])/g)) {
      const cents = Number(m[1]!.replace(/,/g, '')) * 100 + Number(m[2])
      if (cents > 0 && cents < 10_000_000) out.add(cents)
    }
  }
  return [...out].sort((a, b) => b - a).slice(0, 8)
}

/** Parses a typed price ("12.99", "$12", "12,99") to cents, or null. */
export function parsePrice(text: string): number | null {
  const m = /^\s*\$?\s*(\d{1,6})(?:[.,](\d{1,2}))?\s*$/.exec(text)
  if (!m) return null
  const cents = Number(m[1]) * 100 + (m[2] ? Number(m[2].padEnd(2, '0')) : 0)
  return cents > 0 ? cents : null
}
