import { z } from 'zod'
import { opportunitiesResponseSchema, opportunitySchema, trackResponseSchema } from '../../analytics/adjustments/opportunityProtocol'
import { useCallback, useEffect, useMemo } from 'react'
import { suggestResponseSchema, type SuggestRequestItem, type SuggestResponse } from '../../analytics/categories/suggestProtocol'
import { identifyResponseSchema, identityResponseSchema, type IdentifyResponse } from '../../analytics/products/identityProtocol'
import { photoEvidenceResponseSchema, photoSearchResponseSchema } from '../../analytics/products/photoMatch'
import { useCloud } from '../../cloud/CloudContext'
import { useCloudDataset } from '../../cloud/CloudDatasetContext'
import type { OverridesStore } from '../../persistence/overridesStore'
import type { AdjustmentServices, CatalogEditor, DealServices, PhotoServices } from './context'
import { couponBooksResponseSchema, dealsResponseSchema } from '../../analytics/deals/dealProtocol'
import { Button, Notice } from '../cloud/primitives'
import { Dashboard } from './Dashboard'

const timeFmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

/**
 * Cloud dashboard. The owner's full normalized dataset comes from the
 * in-memory session cache (CloudDatasetProvider): the first visit loads it
 * through the existing owner-only export endpoints (one request per page,
 * never per record); later visits reuse it. "Reload dashboard" re-reads D1
 * only — it does not ask the iPhone to refresh from Costco.
 */
export function CloudDashboard({ overridesStore, today }: { overridesStore?: OverridesStore; today?: string }) {
  const cache = useCloudDataset()
  if (!cache) throw new Error('CloudDashboard must be used inside <CloudDatasetProvider>')
  const { dataset, loading, error, loadedAt, stale, ensureLoaded, reload, identities, addIdentities, removeIdentity } = cache
  const { api, handle } = useCloud()
  // Owner-only AI category suggestions. Errors become plain messages (a lost session signs out as usual).
  const suggester = useCallback(
    async (items: SuggestRequestItem[]): Promise<SuggestResponse> => {
      let raw: unknown
      try {
        raw = await api.suggestCategories(items)
      } catch (e) {
        throw new Error(handle(e), { cause: e })
      }
      const parsed = suggestResponseSchema.safeParse(raw)
      if (!parsed.success) throw new Error('The AI suggestion response was not in the expected format.')
      return parsed.data as SuggestResponse
    },
    [api, handle],
  )
  // Product identification by item number: cache first, targeted web search for unknown items.
  const identifier = useCallback(
    async (items: SuggestRequestItem[]): Promise<IdentifyResponse> => {
      let raw: unknown
      try {
        raw = await api.identifyProducts(items)
      } catch (e) {
        throw new Error(handle(e), { cause: e })
      }
      const parsed = identifyResponseSchema.safeParse(raw)
      if (!parsed.success) throw new Error('The product lookup response was not in the expected format.')
      return parsed.data as IdentifyResponse
    },
    [api, handle],
  )
  // Owner-confirmed identities: saved in the owner's own catalog, then applied without a reload.
  const catalog = useMemo<CatalogEditor>(() => {
    const call = async (send: () => Promise<unknown>): Promise<unknown> => {
      try {
        return await send()
      } catch (e) {
        throw new Error(handle(e), { cause: e })
      }
    }
    const saved = (raw: unknown) => {
      const parsed = identityResponseSchema.safeParse(raw)
      if (!parsed.success) throw new Error('The catalog response was not in the expected format.')
      addIdentities([parsed.data.identity])
    }
    return {
      confirm: async (itemNumber, receiptDescription, fields) => saved(await call(() => api.confirmIdentity({ itemNumber, receiptDescription, ...fields }))),
      update: async (itemNumber, fields) => saved(await call(() => api.updateIdentity(itemNumber, fields))),
      remove: async (itemNumber) => {
        await call(() => api.removeIdentity(itemNumber))
        removeIdentity(itemNumber)
      },
    }
  }, [api, handle, addIdentities, removeIdentity])
  // Photo matching's cloud steps; the on-device steps (OCR, barcodes, local match) need no server.
  const photo = useMemo<PhotoServices>(() => {
    const call = async (send: () => Promise<unknown>): Promise<unknown> => {
      try {
        return await send()
      } catch (e) {
        throw new Error(handle(e), { cause: e })
      }
    }
    return {
      evidence: async (image) => {
        const parsed = photoEvidenceResponseSchema.safeParse(await call(() => api.photoEvidence(image)))
        if (!parsed.success) throw new Error('The photo analysis response was not in the expected format.')
        return parsed.data.evidence
      },
      search: async (req) => {
        const parsed = photoSearchResponseSchema.safeParse(await call(() => api.photoSearch(req)))
        if (!parsed.success) throw new Error('The product search response was not in the expected format.')
        return parsed.data
      },
    }
  }, [api, handle])
  // Tracked price adjustments, in the owner's own D1. The server computes every amount from the synced purchases.
  const adjustments = useMemo<AdjustmentServices>(() => {
    const call = async <T,>(send: () => Promise<unknown>, schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } }): Promise<T> => {
      let raw: unknown
      try {
        raw = await send()
      } catch (e) {
        throw new Error(handle(e), { cause: e })
      }
      const parsed = schema.safeParse(raw)
      if (!parsed.success) throw new Error('The price-adjustment response was not in the expected format.')
      return parsed.data
    }
    return {
      list: async () => (await call(() => api.listOpportunities(), opportunitiesResponseSchema)).opportunities,
      track: (req) => call(() => api.trackOpportunities(req), trackResponseSchema),
      update: async (lineId, status) => (await call(() => api.updateOpportunity(lineId, status), z.object({ opportunity: opportunitySchema }))).opportunity,
    }
  }, [api, handle])
  // Coupon-book deals: the cloud fetches the public feed and pages when the owner asks; this device reads them.
  const deals = useMemo<DealServices>(() => {
    const call = async <T,>(send: () => Promise<unknown>, schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } }): Promise<T> => {
      let raw: unknown
      try {
        raw = await send()
      } catch (e) {
        throw new Error(handle(e), { cause: e })
      }
      const parsed = schema.safeParse(raw)
      if (!parsed.success) throw new Error('The coupon-deals response was not in the expected format.')
      return parsed.data
    }
    return {
      list: async () => (await call(() => api.listDeals(), dealsResponseSchema)).deals,
      books: async () => (await call(() => api.couponBooks(), couponBooksResponseSchema)).books,
      pageImage: async (pageUrl) => {
        try {
          return await api.couponPageImage(pageUrl)
        } catch (e) {
          throw new Error(handle(e), { cause: e })
        }
      },
      savePage: (req) => call(() => api.saveCouponPage(req), dealsResponseSchema.extend({ saved: z.number() })),
    }
  }, [api, handle])
  useEffect(() => ensureLoaded(), [ensureLoaded])

  const tombstoned = dataset?.meta.counts.tombstoned ?? 0
  const source = useMemo(() => ({ source: 'cloud' as const, excludedTombstonedRecords: tombstoned }), [tombstoned])
  const reloadButton = (
    <Button onClick={reload} disabled={loading} title="Downloads the latest data from your cloud. It does not refresh from Costco.">
      {loading && dataset ? 'Reloading…' : 'Reload dashboard'}
    </Button>
  )

  return (
    <div className="space-y-4">
      {error && <Notice tone="error">{error}</Notice>}
      {stale && !loading && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-sky-300 bg-sky-50 px-4 py-2.5 text-sm text-sky-950">
          <span>Your cloud has new data since this dashboard was loaded.</span>
          <Button variant="primary" onClick={reload}>
            Reload dashboard
          </Button>
        </div>
      )}
      {!dataset && !error && (
        <p role="status" className="py-10 text-center text-sm text-slate-600">
          Loading your data…
        </p>
      )}
      {!dataset && error && <div>{reloadButton}</div>}
      {dataset && (
        <Dashboard
          data={dataset.data}
          source={source}
          suggester={suggester}
          identifier={identifier}
          productIdentities={identities}
          onIdentities={addIdentities}
          catalog={catalog}
          photo={photo}
          adjustments={adjustments}
          deals={deals}
          {...(overridesStore ? { overridesStore } : {})}
          {...(today ? { today } : {})}
          toolbar={
            <>
              {loadedAt && <span className="text-xs text-slate-500">Loaded {timeFmt.format(loadedAt)}</span>}
              {reloadButton}
            </>
          }
        />
      )}
    </div>
  )
}
