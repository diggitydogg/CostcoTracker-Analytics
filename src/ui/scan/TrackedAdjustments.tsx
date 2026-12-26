import { useState } from 'react'
import { isExpired, type Opportunity, type OpportunityStatus } from '../../analytics/adjustments/opportunityProtocol'
import { useDashboard } from '../dashboard/context'
import { count, date, money } from '../dashboard/format'
import { Badge, Panel } from '../dashboard/ui'
import { secondary } from './scanShared'

/**
 * Price adjustments the owner chose to track (saved in their own cloud), as a
 * checklist for the warehouse: open ones first with their deadlines, then
 * claimed and dismissed ones. Each total is the sum of the rows shown.
 */
export function TrackedAdjustments({ opportunities, error, onChange }: { opportunities: Opportunity[] | null; error: string | null; onChange: (o: Opportunity) => void }) {
  const { adjustments, lookups, open, today } = useDashboard()
  const [busy, setBusy] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)
  if (!adjustments) return null

  const set = async (o: Opportunity, status: OpportunityStatus) => {
    setBusy(o.lineId)
    setFailure(null)
    try {
      onChange(await adjustments.update(o.lineId, status))
    } catch (e) {
      setFailure(e instanceof Error ? e.message : 'That change was not saved. Try again.')
    } finally {
      setBusy(null)
    }
  }

  const list = opportunities ?? []
  const openNow = list.filter((o) => o.status === 'open' && !isExpired(o, today)).sort((a, b) => a.deadline.localeCompare(b.deadline))
  const expired = list.filter((o) => isExpired(o, today))
  const claimed = list.filter((o) => o.status === 'claimed')
  const dismissed = list.filter((o) => o.status === 'dismissed')
  const sum = (os: Opportunity[]) => os.reduce((a, o) => a + o.savingsCents, 0)

  const row = (o: Opportunity) => {
    const receiptId = lookups.lineById.get(o.lineId)?.receiptId
    const left = Math.round((Date.parse(o.deadline) - Date.parse(today)) / 86_400_000) + 1
    const label = `${o.description} #${o.itemNumber}`
    return (
      <li key={o.lineId} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-3 py-2.5 text-sm">
        <div className="min-w-0">
          <p className="break-words text-slate-900">
            {o.description} <span className="text-slate-500">#{o.itemNumber}</span>
          </p>
          <p className="text-xs text-slate-600">
            Bought {date(o.purchaseDate)} · {o.warehouse ?? 'Warehouse unknown'} · paid {money(o.paidUnitCents)} → {money(o.priceNowCents)} ({o.priceSource === 'photo' ? 'from a photo' : o.priceSource === 'coupon' ? 'from the coupon book' : 'typed'}) ×{' '}
            {count(o.qualifyingQuantity)}
          </p>
          <p className="text-xs text-slate-600">
            {o.status === 'open'
              ? isExpired(o, today)
                ? `Window ended ${date(o.deadline)}`
                : `Ask by ${date(o.deadline)} · ${count(left)} day${left === 1 ? '' : 's'} left`
              : `${o.status === 'claimed' ? 'Claimed' : 'Dismissed'} ${o.resolvedAt ? date(o.resolvedAt.slice(0, 10)) : ''}`}
            {!receiptId && ' · this purchase is no longer in your synced data'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={o.status === 'claimed' ? 'sky' : o.status === 'open' && !isExpired(o, today) ? 'green' : 'slate'}>{money(o.savingsCents)}</Badge>
          {receiptId && (
            <button type="button" className="text-xs font-medium text-sky-800 underline underline-offset-2" onClick={() => open({ kind: 'receipt', id: receiptId })} aria-label={`Receipt for ${label}`}>
              Receipt
            </button>
          )}
          {o.status === 'open' ? (
            <>
              <button type="button" className={secondary} disabled={busy === o.lineId} onClick={() => void set(o, 'claimed')} aria-label={`Mark ${label} claimed`}>
                Claimed
              </button>
              <button type="button" className={secondary} disabled={busy === o.lineId} onClick={() => void set(o, 'dismissed')} aria-label={`Dismiss ${label}`}>
                Dismiss
              </button>
            </>
          ) : (
            <button type="button" className={secondary} disabled={busy === o.lineId} onClick={() => void set(o, 'open')} aria-label={`Reopen ${label}`}>
              Reopen
            </button>
          )}
        </div>
      </li>
    )
  }

  return (
    <Panel
      title="Tracked price adjustments"
      subtitle={
        opportunities === null
          ? 'Loading…'
          : `${count(openNow.length)} open, about ${money(sum(openNow))} · claimed so far ${money(sum(claimed))} (${count(claimed.length)}). Estimates from your recorded unit prices; Costco decides.`
      }
    >
      {error && (
        <p role="alert" className="mb-2 text-sm text-red-800">
          {error}
        </p>
      )}
      {failure && (
        <p role="alert" className="mb-2 text-sm text-red-800">
          {failure}
        </p>
      )}
      {opportunities !== null && list.length === 0 && !error && (
        <p className="text-sm text-slate-600">Nothing tracked yet. Scan a shelf tag or sale sign, check a price adjustment, and choose “Track until I claim it”.</p>
      )}
      {openNow.length > 0 && (
        <ul aria-label="Open price adjustments" className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {openNow.map(row)}
        </ul>
      )}
      {expired.length + claimed.length + dismissed.length > 0 && (
        <div className="mt-3">
          <button type="button" className="text-sm font-medium text-sky-800 underline underline-offset-2" aria-expanded={showDone} onClick={() => setShowDone((v) => !v)}>
            {showDone ? 'Hide' : 'Show'} claimed, dismissed and expired ({count(expired.length + claimed.length + dismissed.length)})
          </button>
          {showDone && (
            <ul aria-label="Resolved price adjustments" className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200">
              {[...expired, ...claimed, ...dismissed].map(row)}
            </ul>
          )}
        </div>
      )}
    </Panel>
  )
}
