import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { buildSuggestionItems } from '../../analytics/categories/suggestProtocol'
import {
  canSaveIdentity,
  combineEvidence,
  confidenceLabel,
  confirmMatch,
  decide,
  matchLocal,
  mergeExternal,
  needsExternal,
  photoSearchRequest,
  type ConfirmedPhotoMatch,
  type MatchSource,
  type PhotoEvidence,
  type PhotoMatchCandidate,
  type PhotoMatchResult,
} from '../../analytics/products/photoMatch'
import { useDashboard } from '../dashboard/context'
import { IdentityForm } from '../dashboard/details/IdentityForm'
import { count, date, share } from '../dashboard/format'
import { Badge } from '../dashboard/ui'
import { primary, secondary, useMatchableItems, type Capture } from './scanShared'

const SOURCE_TEXT: Record<MatchSource, string> = {
  'on-device': 'text or barcode read on this device',
  typed: 'text you typed',
  image: 'AI description of the photo',
  'local-catalog': 'your purchases and catalog',
  external: 'a Costco product listing',
}

type State =
  | { kind: 'result'; result: PhotoMatchResult; aiUsed: boolean; note: string | null }
  | { kind: 'working'; label: string }

/**
 * "Identify this item": the owner's purchases are matched in the browser
 * first. Only if that cannot identify the item — and only when the owner
 * asks — the photo goes to Workers AI in the owner's Cloudflare account; a web
 * search with the generic product text follows only if still needed. Nothing
 * is saved unless the owner confirms; existing identities are never overwritten.
 */
export function IdentifyPanel({
  capture,
  onCheckPrice,
  now = () => new Date(),
}: {
  capture: Capture
  /** Switches to the price-adjustment check for this item. */
  onCheckPrice: (itemNumber: string) => void
  now?: () => Date
}) {
  const { s, photo, catalog, open } = useDashboard()
  const items = useMatchableItems()
  const initial = useMemo(() => decide(capture.evidence, matchLocal(capture.evidence, items), false), [capture, items])
  const [state, setState] = useState<State>({ kind: 'result', result: initial, aiUsed: false, note: null })
  const [saving, setSaving] = useState<string | null>(null)
  // The run in flight; a newer run (or leaving: a new capture remounts this panel) makes older results stale.
  const runRef = useRef(0)
  useEffect(() => {
    const run = runRef
    return () => void run.current++
  }, [])

  const analyzeWithAi = async () => {
    if (!photo || !capture.image) return
    const run = ++runRef.current
    const done = (result: PhotoMatchResult, aiUsed: boolean, note: string | null = null) => run === runRef.current && setState({ kind: 'result', result, aiUsed, note })
    setState({ kind: 'working', label: 'Analyzing the photo in your Cloudflare account…' })
    let evidence: PhotoEvidence
    try {
      evidence = combineEvidence(capture.evidence, await photo.evidence(capture.image.dataUrl))
    } catch (e) {
      return done(initial, false, `Photo analysis failed: ${e instanceof Error ? e.message : 'please try again.'}`)
    }
    const local = matchLocal(evidence, items)
    const query = photoSearchRequest(evidence)
    if (!needsExternal(evidence, local) || !query) return done(decide(evidence, local, false), true)
    if (run === runRef.current) setState({ kind: 'working', label: 'Searching Costco product listings…' })
    try {
      const found = await photo.search(query)
      if (!found.searchConfigured) return done(decide(evidence, local, false), true, 'Web search is not set up on this cloud, so only your purchases were checked.')
      done(decide(evidence, mergeExternal(evidence, local, found.candidates, items), true), true)
    } catch (e) {
      done(decide(evidence, local, false), true, `The product search failed (${e instanceof Error ? e.message : 'try again later'}); only your purchases were checked.`)
    }
  }

  const openItem = (c: PhotoMatchCandidate) => {
    const m: ConfirmedPhotoMatch | null = confirmMatch(c, now())
    if (m) open({ kind: 'item', itemNumber: m.itemNumber, match: m })
  }
  const receiptText = (itemNumber: string) =>
    buildSuggestionItems([{ itemNumber, descriptions: s.items.byItemNumber.get(itemNumber)?.descriptions ?? [] }])[0]?.descriptions[0] ?? null

  if (state.kind === 'working') {
    return (
      <div role="status" aria-live="polite" className="space-y-2 text-sm text-slate-700">
        {state.label}
        <div className="h-1.5 rounded-full bg-slate-100" aria-hidden>
          <div className="h-1.5 w-1/4 animate-pulse rounded-full bg-sky-700" />
        </div>
        <button type="button" className={secondary} onClick={() => setState({ kind: 'result', result: initial, aiUsed: false, note: null })}>
          Cancel
        </button>
      </div>
    )
  }
  const { result, aiUsed, note } = state
  return (
    <div className="space-y-4">
      <ResultSummary result={result} aiUsed={aiUsed} />
      {note && <p className="max-w-readable text-xs text-slate-600">{note}</p>}
      {result.candidates.length > 0 && (
        <ul aria-label="Matching items" className="space-y-3">
          {result.candidates.map((c) => (
            <li key={c.itemNumber ?? c.canonicalName}>
              <CandidateCard
                candidate={c}
                onOpen={() => openItem(c)}
                onCheckPrice={c.itemNumber && c.purchases && c.purchases.purchaseEvents > 0 ? () => onCheckPrice(c.itemNumber!) : null}
                onSave={catalog && canSaveIdentity(c) && receiptText(c.itemNumber!) ? () => setSaving(c.itemNumber) : null}
              />
              {saving === c.itemNumber && catalog && (
                <IdentityForm
                  itemName={c.canonicalName}
                  initial={{ canonicalName: result.evidence.productName ?? c.canonicalName, brand: result.evidence.brand, productType: result.evidence.productType }}
                  submitLabel="Save to my catalog"
                  onCancel={() => setSaving(null)}
                  onSubmit={async (fields) => {
                    await catalog.confirm(c.itemNumber!, receiptText(c.itemNumber!)!, fields)
                    setSaving(null)
                    openItem(c)
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {photo && capture.image && !aiUsed && result.status !== 'match' && (
        <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <p className="max-w-readable text-sm text-slate-700">
            Not identified on this device? The photo — and nothing else — can be sent to Workers AI in your own Cloudflare account to describe the product. Your purchases
            are not sent.
          </p>
          <button type="button" className={secondary} onClick={() => void analyzeWithAi()}>
            Analyze photo with AI
          </button>
        </div>
      )}
    </div>
  )
}

function ResultSummary({ result, aiUsed }: { result: PhotoMatchResult; aiUsed: boolean }) {
  const heading: Record<PhotoMatchResult['status'], string> = {
    match: 'This looks like your item',
    candidates: 'A few possible matches — choose the right one',
    'low-confidence': 'Only weak matches — check carefully',
    none: result.searchedExternally ? 'No matching product found' : 'No match in your purchases',
    unreadable: 'Couldn’t read this photo',
  }
  return (
    <div role="status" aria-live="polite" className="space-y-1">
      <h4 className="text-[0.9375rem] font-semibold text-slate-900">{heading[result.status]}</h4>
      {aiUsed && <p className="text-xs text-slate-600">Read on this device and described by AI in your Cloudflare account.</p>}
      {result.status === 'unreadable' && (
        <p className="max-w-readable text-sm text-slate-700">Get closer to the label or shelf tag, with good light, and hold steady — or type the item number.</p>
      )}
      {result.status === 'none' && <p className="max-w-readable text-sm text-slate-700">Try a photo of the shelf tag or the front of the package, or type the item number.</p>}
    </div>
  )
}

function CandidateCard({
  candidate: c,
  onOpen,
  onCheckPrice,
  onSave,
}: {
  candidate: PhotoMatchCandidate
  onOpen: () => void
  onCheckPrice: (() => void) | null
  onSave: (() => void) | null
}) {
  const id = useId()
  return (
    <article aria-labelledby={id} className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
      <div className="min-w-0">
        <h5 id={id} className="text-sm font-semibold break-words text-slate-900">
          {c.canonicalName}
        </h5>
        <p className="text-xs text-slate-500">
          {c.itemNumber ? `Item #${c.itemNumber}` : 'Item number unknown'}
          {c.brand && ` · ${c.brand}`}
        </p>
      </div>
      <p className="flex flex-wrap items-center gap-1.5 text-xs">
        <Badge tone={c.confidence >= 0.75 ? 'green' : c.confidence >= 0.45 ? 'amber' : 'slate'}>
          {confidenceLabel(c.confidence)} · {share(c.confidence, 0)}
        </Badge>
        {c.ownerConfirmed && <Badge tone="sky">Owner confirmed</Badge>}
      </p>
      <ul className="list-disc space-y-0.5 pl-5 text-xs text-slate-700">
        {c.reasons.map((r) => (
          <li key={r} className="break-words">
            {r}
          </li>
        ))}
      </ul>
      <p className="text-xs text-slate-600">
        Based on {c.sources.map((x) => SOURCE_TEXT[x]).join(', ')}.{' '}
        {c.purchases === null
          ? 'Not in your purchases.'
          : c.purchases.purchaseEvents === 0
            ? 'No purchase record — seen only in returns or price adjustments.'
            : `Bought ${count(c.purchases.purchaseEvents)} ${c.purchases.purchaseEvents === 1 ? 'time' : 'times'}${c.purchases.lastPurchaseDate ? `, last on ${date(c.purchases.lastPurchaseDate)}` : ''}.`}
      </p>
      {(c.purchases !== null || onSave) && (
        <div className="flex flex-wrap gap-2">
          {c.purchases !== null && (
            <button type="button" className={primary} onClick={onOpen} aria-label={`This is it: open ${c.canonicalName}`}>
              This is it — open item
            </button>
          )}
          {onCheckPrice && (
            <button type="button" className={secondary} onClick={onCheckPrice} aria-label={`Check a price adjustment for ${c.canonicalName}`}>
              Check price adjustment
            </button>
          )}
          {onSave && (
            <button type="button" className={secondary} onClick={onSave} aria-label={`Save ${c.canonicalName} as my product identity`}>
              Save as my product…
            </button>
          )}
        </div>
      )}
    </article>
  )
}
