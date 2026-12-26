import { useId, useMemo, useState } from 'react'
import { ITEM_NUMBER_PATTERN } from '../../analytics/categories/suggestProtocol'
import { ADJUSTMENT_WINDOW_DAYS, REASON_TEXT, checkPriceAdjustment, parsePrice, type AdjustmentLine } from '../../analytics/adjustments/priceAdjustment'
import type { Opportunity } from '../../analytics/adjustments/opportunityProtocol'
import { decide, matchLocal, PHOTO_MATCH } from '../../analytics/products/photoMatch'
import { useDashboard } from '../dashboard/context'
import { count, date, money } from '../dashboard/format'
import { Badge } from '../dashboard/ui'
import { field, primary, secondary, useMatchableItems, type Capture } from './scanShared'

const OTHER = '__other__'

/**
 * "Is there a price adjustment?": the owner says which item and what it costs
 * now (picked from prices read on the tag, or typed — never guessed), and
 * every purchase of it is checked against Costco's 30-day window with the
 * same pure function the server uses. Each purchase is listed, qualifying or
 * not, with the reason, and links to its receipt.
 */
export function AdjustmentPanel({ capture, itemNumber: initialItem, onTracked }: { capture: Capture; itemNumber: string | null; onTracked: (all: Opportunity[]) => void }) {
  const { s, lookups, open, today, adjustments } = useDashboard()
  const ids = useId()
  const items = useMatchableItems()

  // Items the photo or text points at that the owner has bought, best first.
  const choices = useMemo(() => {
    // A clear match is offered alone; otherwise only plausible ones (weak text guesses would just be noise here).
    const result = decide(capture.evidence, matchLocal(capture.evidence, items), false)
    const found = (result.status === 'match' ? result.candidates.slice(0, 1) : result.candidates.filter((c) => c.confidence >= PHOTO_MATCH.plausible))
      .filter((c) => c.itemNumber && c.purchases && c.purchases.purchaseEvents > 0)
      .map((c) => ({ itemNumber: c.itemNumber!, name: c.canonicalName }))
    if (initialItem && !found.some((c) => c.itemNumber === initialItem)) {
      const it = s.items.byItemNumber.get(initialItem)
      if (it) found.unshift({ itemNumber: initialItem, name: it.identity?.canonicalName ?? it.descriptions[0] ?? initialItem })
    }
    return found.slice(0, 5)
  }, [capture, items, initialItem, s])

  const [item, setItem] = useState<string>(initialItem ?? (choices.length === 1 ? choices[0]!.itemNumber : choices.length === 0 ? OTHER : ''))
  const [otherItem, setOtherItem] = useState('')
  const [price, setPrice] = useState<string>(capture.prices.length === 0 ? OTHER : '')
  const [otherPrice, setOtherPrice] = useState('')
  const [limit, setLimit] = useState('')
  const [tracking, setTracking] = useState<{ busy: boolean; message: string | null; error: string | null }>({ busy: false, message: null, error: null })

  const itemNumber = item === OTHER ? (ITEM_NUMBER_PATTERN.test(otherItem.trim()) ? otherItem.trim() : null) : item || null
  const priceNowCents = price === OTHER ? parsePrice(otherPrice) : price ? Number(price) : null
  const limitN = /^\d{1,3}$/.test(limit.trim()) && Number(limit) > 0 ? Number(limit) : null

  const lines = useMemo<AdjustmentLine[]>(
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
  const checks = useMemo(
    () => (itemNumber && priceNowCents ? checkPriceAdjustment({ itemNumber, priceNowCents, limit: limitN }, lines, today) : null),
    [itemNumber, priceNowCents, limitN, lines, today],
  )
  const qualifying = checks?.filter((c) => c.qualifies) ?? []
  const total = qualifying.reduce((a, c) => a + c.savingsCents, 0)
  const name = itemNumber ? (s.items.byItemNumber.get(itemNumber)?.identity?.canonicalName ?? s.items.byItemNumber.get(itemNumber)?.descriptions[0] ?? `Item #${itemNumber}`) : null

  const track = async () => {
    if (!adjustments || !itemNumber || !priceNowCents) return
    setTracking({ busy: true, message: null, error: null })
    try {
      const res = await adjustments.track({ itemNumber, priceNowCents, limit: limitN, source: capture.image ? 'photo' : 'typed', today })
      onTracked(res.opportunities)
      setTracking({ busy: false, message: res.tracked.length ? `Tracking ${count(res.tracked.length)} purchase${res.tracked.length === 1 ? '' : 's'} below, in your cloud.` : 'Nothing to track: your cloud has no qualifying purchase of this item.', error: null })
    } catch (e) {
      setTracking({ busy: false, message: null, error: e instanceof Error ? e.message : 'Tracking failed. Try again.' })
    }
  }

  return (
    <div className="space-y-4">
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium text-slate-900">Which item?</legend>
        {choices.map((c) => (
          <label key={c.itemNumber} className="flex min-h-11 items-center gap-2 text-sm text-slate-800">
            <input type="radio" name={`${ids}-item`} value={c.itemNumber} checked={item === c.itemNumber} onChange={() => setItem(c.itemNumber)} className="size-4" />
            <span className="min-w-0 break-words">
              {c.name} <span className="text-slate-500">#{c.itemNumber}</span>
            </span>
          </label>
        ))}
        <label className="flex min-h-11 flex-wrap items-center gap-2 text-sm text-slate-800">
          {choices.length > 0 && <input type="radio" name={`${ids}-item`} checked={item === OTHER} onChange={() => setItem(OTHER)} className="size-4" aria-label="Another item number" />}
          <span className={choices.length > 0 ? 'sr-only' : ''}>Item number</span>
          <input
            value={otherItem}
            onChange={(e) => {
              setOtherItem(e.target.value)
              setItem(OTHER)
            }}
            inputMode="numeric"
            autoComplete="off"
            maxLength={20}
            placeholder={choices.length > 0 ? 'Another item number' : 'e.g. 1234567'}
            aria-label={choices.length > 0 ? 'Another item number' : 'Item number'}
            className={`${field} w-44`}
          />
        </label>
      </fieldset>

      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium text-slate-900">Price now</legend>
        {capture.prices.length > 0 && <p className="text-xs text-slate-600">Prices read from your photo — choose the one the item sells for now (after any instant savings).</p>}
        <div className="flex flex-wrap gap-2">
          {capture.prices.map((p) => (
            <label key={p} className={`${secondary} cursor-pointer has-[:checked]:border-sky-700 has-[:checked]:bg-sky-50 has-[:checked]:text-sky-950`}>
              <input type="radio" name={`${ids}-price`} value={p} checked={price === String(p)} onChange={() => setPrice(String(p))} className="sr-only" />
              {money(p)}
            </label>
          ))}
          <label className="flex items-center gap-2 text-sm text-slate-800">
            <span className="sr-only">{capture.prices.length > 0 ? 'Another price' : 'Price now'}</span>
            <input
              value={otherPrice}
              onChange={(e) => {
                setOtherPrice(e.target.value)
                setPrice(OTHER)
              }}
              onFocus={() => setPrice(OTHER)}
              inputMode="decimal"
              autoComplete="off"
              maxLength={10}
              placeholder={capture.prices.length > 0 ? 'Other, e.g. 12.99' : 'e.g. 12.99'}
              aria-label={capture.prices.length > 0 ? 'Another price' : 'Price now'}
              className={`${field} w-36`}
            />
          </label>
        </div>
        <label className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
          Purchase limit, if the sign shows one
          <input value={limit} onChange={(e) => setLimit(e.target.value)} inputMode="numeric" maxLength={3} placeholder="none" className={`${field} w-20`} />
        </label>
      </fieldset>

      {checks && itemNumber && priceNowCents && (
        <div role="status" aria-live="polite" className="space-y-3">
          <h4 className="text-[0.9375rem] font-semibold text-slate-900">
            {checks.length === 0
              ? `You haven’t bought ${name} (#${itemNumber})`
              : qualifying.length > 0
                ? `You could ask for about ${money(total)} back`
                : `No price adjustment for ${name} at ${money(priceNowCents)}`}
          </h4>
          {checks.length > 0 && (
            <p className="max-w-readable text-xs text-slate-600">
              {name} #{itemNumber} at {money(priceNowCents)}: {count(qualifying.length)} of {count(checks.length)} purchase{checks.length === 1 ? '' : 's'} qualif
              {qualifying.length === 1 ? 'ies' : 'y'}. Costco’s window is {ADJUSTMENT_WINDOW_DAYS} days from purchase; the amount is an estimate from your recorded unit
              price and Costco decides.
            </p>
          )}
          {checks.length > 0 && (
            <ul aria-label="Purchases checked" className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white">
              {checks.map((c) => {
                const receiptId = lookups.lineById.get(c.line.lineId)?.receiptId
                return (
                  <li key={c.line.lineId} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <p className="text-slate-900">
                        {c.line.date ? date(c.line.date) : 'Undated'} · {c.line.warehouse ?? 'Warehouse unknown'}
                      </p>
                      <p className="text-xs text-slate-600">
                        Paid {c.line.unitPriceCents !== null ? money(c.line.unitPriceCents) : 'unknown'} each × {count(c.line.quantity)}
                        {c.qualifies && c.deadline && ` · ask by ${date(c.deadline)} (${count(c.daysLeft ?? 0)} day${c.daysLeft === 1 ? '' : 's'} left)`}
                        {c.qualifies && c.qualifyingQuantity < c.line.quantity && ` · ${count(c.qualifyingQuantity)} within the limit`}
                        {!c.qualifies && c.reason && ` · ${REASON_TEXT[c.reason]}`}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {c.qualifies ? <Badge tone="green">{money(c.savingsCents)}</Badge> : <Badge>Not eligible</Badge>}
                      {receiptId && (
                        <button type="button" className="text-xs font-medium text-sky-800 underline underline-offset-2" onClick={() => open({ kind: 'receipt', id: receiptId })}>
                          Receipt
                        </button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          {adjustments && qualifying.length > 0 && (
            <div className="space-y-1.5">
              <button type="button" className={primary} disabled={tracking.busy} onClick={() => void track()}>
                {tracking.busy ? 'Saving…' : 'Track until I claim it'}
              </button>
              <p className="max-w-readable text-xs text-slate-600">Saves these purchases and the price you saw to your own cloud, so you can tick them off at the warehouse.</p>
            </div>
          )}
          {tracking.message && <p className="text-sm text-slate-700">{tracking.message}</p>}
          {tracking.error && (
            <p role="alert" className="text-sm text-red-800">
              {tracking.error}
            </p>
          )}
        </div>
      )}
      {(!itemNumber || !priceNowCents) && (
        <p className="text-sm text-slate-600">{!itemNumber ? 'Choose the item, or type its item number.' : 'Choose the price now, or type it.'}</p>
      )}
    </div>
  )
}
