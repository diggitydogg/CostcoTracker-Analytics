/**
 * Matches saved coupon-book deals to the owner's own purchases. Pure and
 * deterministic; runs in the browser on the loaded dataset.
 *
 * - Price adjustment: the deal is on now and a purchase from the last 30 days
 *   cost more. With the coupon's sale price ("YOUR COST") the check is exact
 *   (checkPriceAdjustment). With only an amount off, the price now is an
 *   estimate (what you paid before the coupon started, minus the amount off),
 *   and only purchases from before the coupon started count, since later ones
 *   may already have had the discount.
 * - Buy again: the owner has bought the item before and it is on sale now or soon.
 */
import { checkPriceAdjustment, type AdjustmentCheck, type AdjustmentLine } from '../adjustments/priceAdjustment'
import type { Deal } from './dealProtocol'

export type DealMatch = {
  deal: Deal
  /** The owner's item number (as recorded, which may differ in leading zeros). */
  itemNumber: string
  description: string
  /** The price now: the coupon's sale price, or an estimate (see priceIsEstimate). */
  priceNowCents: number | null
  priceIsEstimate: boolean
  /** Qualifying purchases (adjustments only). */
  checks: AdjustmentCheck[]
  savingsCents: number
  purchases: number
  lastPurchaseDate: string | null
}

export type DealMatches = { adjustments: DealMatch[]; buyAgain: DealMatch[] }

const norm = (s: string) => s.replace(/^0+/, '')

export function matchDeals(deals: readonly Deal[], lines: readonly AdjustmentLine[], today: string): DealMatches {
  const byItem = new Map<string, AdjustmentLine[]>()
  for (const l of lines) {
    if (!l.itemNumber) continue
    const k = norm(l.itemNumber)
    byItem.set(k, [...(byItem.get(k) ?? []), l])
  }
  const adjustments: DealMatch[] = []
  const buyAgain: DealMatch[] = []
  const seen = new Set<string>()
  for (const deal of [...deals].sort((a, b) => a.validFrom.localeCompare(b.validFrom))) {
    const key = norm(deal.itemNumber)
    if (deal.validTo < today || seen.has(key)) continue
    const mine = byItem.get(key)
    if (!mine?.length) continue
    seen.add(key)
    const dated = mine.filter((l) => l.date).sort((a, b) => b.date!.localeCompare(a.date!))
    const base = {
      deal,
      itemNumber: mine[0]!.itemNumber!,
      description: dated[0]?.description ?? mine[0]!.description,
      purchases: new Set(mine.map((l) => l.date ?? l.lineId)).size,
      lastPurchaseDate: dated[0]?.date ?? null,
    }
    const active = deal.validFrom <= today
    let priceNowCents: number | null = deal.yourCostCents
    let priceIsEstimate = false
    let candidates = mine
    if (priceNowCents === null && deal.amountOffCents !== null) {
      candidates = mine.filter((l) => l.date !== null && l.date < deal.validFrom)
      const before = candidates.filter((l) => l.unitPriceCents).sort((a, b) => b.date!.localeCompare(a.date!))[0]
      const est = before ? before.unitPriceCents! - deal.amountOffCents : 0
      priceNowCents = est > 0 ? est : null
      priceIsEstimate = true
    }
    if (active && priceNowCents !== null) {
      const checks = checkPriceAdjustment({ itemNumber: deal.itemNumber, priceNowCents, limit: deal.limit }, candidates, today).filter((c) => c.qualifies)
      const savingsCents = checks.reduce((a, c) => a + c.savingsCents, 0)
      if (savingsCents > 0) {
        adjustments.push({ ...base, priceNowCents, priceIsEstimate, checks, savingsCents })
        continue
      }
    }
    buyAgain.push({ ...base, priceNowCents: deal.yourCostCents, priceIsEstimate: false, checks: [], savingsCents: 0 })
  }
  adjustments.sort((a, b) => b.savingsCents - a.savingsCents || a.itemNumber.localeCompare(b.itemNumber))
  buyAgain.sort((a, b) => b.purchases - a.purchases || (b.lastPurchaseDate ?? '').localeCompare(a.lastPurchaseDate ?? '') || a.itemNumber.localeCompare(b.itemNumber))
  return { adjustments, buyAgain }
}
