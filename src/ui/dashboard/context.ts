import { createContext, useContext } from 'react'
import type { AnalyticsSnapshot, CategoryOverride, CategoryOverrides, PurchaseLine } from '../../analytics'
import type { PriceAdjustment, Return } from '../../domain/export/v1'
import type { SuggestionSession } from './useSuggestionSession'
import type { DeviceReader } from '../photo/deviceReader'
import type { Opportunity, OpportunityStatus, TrackOpportunityRequest } from '../../analytics/adjustments/opportunityProtocol'
import type { OcrLine } from '../../analytics/deals/couponPage'
import type { CouponBookStatus, Deal, SavePageRequest } from '../../analytics/deals/dealProtocol'
import type { ConfirmedPhotoMatch, ExternalCandidate, PhotoEvidence, PhotoSearchRequest } from '../../analytics/products/photoMatch'

/** What the drill-down drawer can show. Everything is addressed by opaque IDs. */
export type Drill =
  /** `match`: set when the owner opened this item by confirming a photo match. */
  | { kind: 'item'; itemNumber: string; match?: ConfirmedPhotoMatch }
  | { kind: 'receipt'; id: string }
  | {
      kind: 'records'
      title: string
      description?: string
      receiptIds?: readonly string[]
      returnIds?: readonly string[]
      adjustmentIds?: readonly string[]
    }
  | { kind: 'inflation-link'; granularity: 'year' | 'month'; index: number }

export type Lookups = {
  lineById: Map<string, PurchaseLine>
  returnById: Map<string, Return>
  adjustmentById: Map<string, PriceAdjustment>
  /** Display label of each receipt's warehouse group (placeholder/unknown handled by the engine). */
  warehouseLabelByReceipt: Map<string, string>
}

export type OverridesState = {
  overrides: CategoryOverrides
  setOverride: (itemNumber: string, value: CategoryOverride | null) => void
  /** Whether overrides are saved on this device (false: kept for this tab only). */
  persistent: boolean
  error: string | null
}

/** The owner's own fields for a confirmed product identity. */
export type IdentityFields = { canonicalName: string; brand: string | null; productType: string | null }

/**
 * Owner-confirmed catalog identities (cloud mode). Each call saves to the
 * owner's own catalog and updates the dashboard; failures reject with a
 * plain-language Error message.
 */
export type CatalogEditor = {
  confirm: (itemNumber: string, receiptDescription: string, fields: IdentityFields) => Promise<void>
  update: (itemNumber: string, fields: IdentityFields) => Promise<void>
  remove: (itemNumber: string) => Promise<void>
}

/** Cloud photo-matching services (the on-device steps need no server). */
export type PhotoServices = {
  /** AI step: the photo goes to Workers AI in the owner's Cloudflare account. */
  evidence: (image: string) => Promise<PhotoEvidence>
  /** Search step: generic product text only. */
  search: (req: PhotoSearchRequest) => Promise<{ searchConfigured: boolean; candidates: ExternalCandidate[] }>
  /** The on-device steps; defaults to the browser's (tests inject a fake: jsdom has no image decoding or WebAssembly OCR). */
  device?: DeviceReader
}

/** Tracked price-adjustment opportunities, saved in the owner's own cloud (cloud mode). Rejects with a plain-language Error. */
export type AdjustmentServices = {
  list: () => Promise<Opportunity[]>
  /** Tracks every qualifying purchase of the item at this price; resolves with the full, updated list. */
  track: (req: TrackOpportunityRequest) => Promise<{ tracked: Opportunity[]; opportunities: Opportunity[] }>
  update: (lineId: string, status: OpportunityStatus) => Promise<Opportunity>
}

/** Coupon-book deals (cloud mode). Rejects with a plain-language Error. */
export type DealServices = {
  /** Saved deals that have not ended. */
  list: () => Promise<Deal[]>
  /** Current and upcoming books from the Costco Insider feed (one request to the site). */
  books: () => Promise<CouponBookStatus[]>
  /** One unread page image, fetched by the owner's cloud for reading on this device. */
  pageImage: (pageUrl: string) => Promise<Blob>
  /** Saves what was read from a page; resolves with all saved deals. */
  savePage: (req: SavePageRequest) => Promise<{ saved: number; deals: Deal[] }>
  /** Reads a page image on this device; defaults to the browser's (tests inject a fake: jsdom has no WebAssembly OCR). */
  reader?: CouponPageReader
}

/** Reads one coupon-book page image on the device into OCR lines with word positions. */
export type CouponPageReader = {
  read: (image: Blob, onProgress: (f: number) => void) => Promise<OcrLine[]>
  release: () => void
}

export type DashboardContextValue = {
  s: AnalyticsSnapshot
  lookups: Lookups
  /**
   * Shows a detail. `anchor`: what the person is looking at in the list, kept still if opening the
   * detail resizes the list (defaults to the tapped control) — for opens that start outside the list.
   */
  open: (d: Drill, options?: { anchor?: Element | null }) => void
  /** What the detail (sheet or pane) currently shows, so lists can highlight the selection. */
  selected: Drill | null
  overrides: OverridesState
  /** Today's date (YYYY-MM-DD), used only for "days ago" wording. */
  today: string
  /** Optional AI category suggestions (cloud mode only); null when unavailable. */
  ai: SuggestionSession | null
  /** Owner-confirmed identities (cloud mode only); null when unavailable. */
  catalog: CatalogEditor | null
  /** Photo matching's cloud steps (cloud mode only); null when unavailable. */
  photo: PhotoServices | null
  /** Tracked price adjustments (cloud mode only); null when unavailable. */
  adjustments: AdjustmentServices | null
  /** Coupon-book deals (cloud mode only); null when unavailable. */
  deals: DealServices | null
}

export const DashboardContext = createContext<DashboardContextValue | null>(null)

export function useDashboard(): DashboardContextValue {
  const v = useContext(DashboardContext)
  if (!v) throw new Error('useDashboard must be used inside <Dashboard>')
  return v
}
