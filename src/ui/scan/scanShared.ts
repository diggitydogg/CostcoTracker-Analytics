import { useMemo } from 'react'
import type { AdjustmentLine } from '../../analytics/adjustments/priceAdjustment'
import type { MatchableItem, PhotoEvidence } from '../../analytics/products/photoMatch'
import { useDashboard } from '../dashboard/context'

/** What was captured on the Scan page: a photo read on this device, or text the owner typed. */
export type Capture = {
  /** The prepared photo (re-encoded, no metadata); null for typed text. */
  image: { dataUrl: string; canvas?: HTMLCanvasElement } | null
  /** Lines of text read on the device (or typed). */
  lines: string[]
  evidence: PhotoEvidence
  /** Prices visible in the text, in cents, largest first; never chosen automatically. */
  prices: number[]
  /** Set when the owner started from a coupon-book deal (the price came from the book). */
  origin?: 'coupon'
}

const btn = 'inline-flex min-h-11 items-center justify-center rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40'
export const primary = `${btn} bg-slate-900 text-white hover:bg-slate-800`
export const secondary = `${btn} border border-slate-300 bg-white text-slate-900 hover:bg-slate-100`
export const field = 'min-h-11 min-w-0 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm'

/** The owner's items in the shape photo matching needs. */
export function useMatchableItems(): MatchableItem[] {
  const { s } = useDashboard()
  return useMemo(
    () => s.items.items.map((i) => ({ itemNumber: i.itemNumber, descriptions: i.descriptions, identity: i.identity, purchaseEvents: i.purchaseEvents, lastPurchaseDate: i.lastPurchaseDate })),
    [s],
  )
}

/** Every purchase line in the shape the price-adjustment check needs. */
export function useAdjustmentLines(): AdjustmentLine[] {
  const { s, lookups } = useDashboard()
  return useMemo(
    () =>
      s.index.lines.map((l) => ({
        lineId: l.id,
        itemNumber: l.itemNumber,
        description: l.description,
        date: l.date,
        sourceType: l.sourceType,
        warehouse: lookups.warehouseLabelByReceipt.get(l.receiptId) ?? l.warehouse,
        quantity: l.quantity,
        unitPriceCents: l.unitPriceCents,
      })),
    [s, lookups],
  )
}
