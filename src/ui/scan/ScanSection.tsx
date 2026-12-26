import { useEffect, useId, useRef, useState } from 'react'
import { visiblePrices } from '../../analytics/adjustments/priceAdjustment'
import type { Opportunity } from '../../analytics/adjustments/opportunityProtocol'
import { evidenceFromText } from '../../analytics/products/photoMatch'
import { useDashboard } from '../dashboard/context'
import { count, money, share } from '../dashboard/format'
import { Panel } from '../dashboard/ui'
import { browserDeviceReader } from '../photo/deviceReader'
import type { OnDeviceRead } from '../photo/onDevice'
import { PhotoInputError } from '../photo/prepareImage'
import { DealsPanel } from '../deals/DealsPanel'
import { AdjustmentPanel } from './AdjustmentPanel'
import { IdentifyPanel } from './IdentifyPanel'
import { field, primary, secondary, type Capture } from './scanShared'
import { TrackedAdjustments } from './TrackedAdjustments'

type Action = 'identify' | 'adjust'
type Stage =
  | { kind: 'pick'; notice?: string }
  | { kind: 'working'; image: Capture['image']; label: string; progress: number | null }
  | { kind: 'ready'; capture: Capture }

/**
 * Scan: one page to take a picture (or type what you see), then decide what
 * to do with it — identify the item, or check it for a price adjustment.
 *
 * The photo is read on this device first (text and barcodes); nothing leaves
 * the browser for that. The optional AI step, inside "Identify", sends only
 * the photo, only when the owner asks. Tracking a price adjustment saves to
 * the owner's own cloud; amounts are computed there from synced purchases.
 */
export function ScanSection() {
  const { photo, adjustments } = useDashboard()
  const device = photo?.device ?? browserDeviceReader
  const [stage, setStage] = useState<Stage>({ kind: 'pick' })
  const [action, setAction] = useState<Action | null>(null)
  const [adjustItem, setAdjustItem] = useState<string | null>(null)
  const [typed, setTyped] = useState('')
  const cameraRef = useRef<HTMLInputElement>(null)
  const libraryRef = useRef<HTMLInputElement>(null)
  const ids = useId()
  const runRef = useRef(0)

  const [tracked, setTracked] = useState<Opportunity[] | null>(null)
  const [trackedError, setTrackedError] = useState<string | null>(null)
  useEffect(() => () => device.release(), [device])
  useEffect(() => {
    if (!adjustments) return
    let live = true
    adjustments.list().then(
      (o) => live && setTracked(o),
      (e: unknown) => live && (setTracked([]), setTrackedError(e instanceof Error ? e.message : 'Tracked price adjustments could not be loaded.')),
    )
    return () => {
      live = false
    }
  }, [adjustments])

  const ready = (capture: Capture) => {
    setAction(null)
    setAdjustItem(null)
    setStage({ kind: 'ready', capture })
  }

  const fromPhoto = async (file: File) => {
    const run = ++runRef.current
    setStage({ kind: 'working', image: null, label: 'Preparing the photo…', progress: null })
    let image: NonNullable<Capture['image']>
    try {
      image = await device.prepare(file)
    } catch (e) {
      if (run === runRef.current) setStage({ kind: 'pick', notice: e instanceof PhotoInputError ? e.message : 'That photo could not be opened. Try another one.' })
      return
    }
    if (run !== runRef.current) return
    const reading = 'Reading text and barcodes on this device…'
    setStage({ kind: 'working', image, label: reading, progress: 0 })
    let read: OnDeviceRead = { lines: [], barcodes: [] }
    try {
      read = await device.read(image, (p) => run === runRef.current && setStage({ kind: 'working', image, label: reading, progress: p }))
    } catch {
      // On-device reading unavailable (e.g. the OCR files could not load): carry on with nothing read.
    }
    if (run !== runRef.current) return
    ready({ image, lines: read.lines, evidence: evidenceFromText(read.lines, read.barcodes, 'on-device'), prices: visiblePrices(read.lines) })
  }

  const fromText = () => {
    const text = typed.trim()
    if (!text) return
    runRef.current++
    ready({ image: null, lines: [text], evidence: evidenceFromText([text], [], 'typed'), prices: visiblePrices([text]) })
  }

  // From a coupon-book deal: the item number and the book's price, then the same price-adjustment check.
  const scanTop = useRef<HTMLDivElement>(null)
  const fromDeal = (itemNumber: string, priceNowCents: number | null) => {
    runRef.current++
    setStage({ kind: 'ready', capture: { image: null, lines: [itemNumber], evidence: evidenceFromText([itemNumber], [], 'typed'), prices: priceNowCents ? [priceNowCents] : [], origin: 'coupon' } })
    setAdjustItem(itemNumber)
    setAction('adjust')
    scanTop.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }

  const reset = () => {
    runRef.current++
    setAction(null)
    setStage({ kind: 'pick' })
  }

  const onFile = (input: HTMLInputElement | null) => {
    const file = input?.files?.[0]
    if (input) input.value = '' // allow choosing the same photo again
    if (file) void fromPhoto(file)
  }

  const capture = stage.kind === 'ready' ? stage.capture : null

  return (
    <div className="space-y-4">
      <div ref={scanTop} className="scroll-mt-4" />
      <Panel title="Scan" subtitle="Take a picture of a shelf tag, sale sign or package — or type what you see — then choose what to do with it.">
        {/* Standard file inputs: on iPhone "Take photo" opens the camera, "Choose photo" the library. */}
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden aria-label="Take a photo" onChange={(e) => onFile(e.currentTarget)} />
        <input ref={libraryRef} type="file" accept="image/*" hidden aria-label="Choose a photo" onChange={(e) => onFile(e.currentTarget)} />

        {stage.kind === 'pick' && (
          <div className="space-y-4">
            {stage.notice && (
              <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                {stage.notice}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <button type="button" className={primary} onClick={() => cameraRef.current?.click()}>
                Take photo
              </button>
              <button type="button" className={secondary} onClick={() => libraryRef.current?.click()}>
                Choose photo
              </button>
            </div>
            <form
              className="space-y-1.5"
              onSubmit={(e) => {
                e.preventDefault()
                fromText()
              }}
            >
              <label htmlFor={`${ids}-typed`} className="block text-sm text-slate-700">
                Or type the item number or text you see
              </label>
              <div className="flex flex-wrap gap-2">
                <input
                  id={`${ids}-typed`}
                  value={typed}
                  onChange={(e) => setTyped(e.target.value)}
                  maxLength={120}
                  enterKeyHint="go"
                  autoComplete="off"
                  className={`${field} flex-1 basis-48`}
                  placeholder="e.g. 1234567 or Kirkland olive oil"
                />
                <button type="submit" className={secondary} disabled={typed.trim() === ''}>
                  Continue
                </button>
              </div>
            </form>
            <p className="max-w-readable text-xs text-slate-600">Text and barcodes are read on this device. Nothing is sent anywhere unless you ask for AI help below.</p>
          </div>
        )}

        {stage.kind === 'working' && (
          <div className="space-y-3">
            {stage.image && <Preview src={stage.image.dataUrl} />}
            <div role="status" aria-live="polite" className="text-sm text-slate-700">
              {stage.label}
              {stage.progress !== null && ` ${share(stage.progress, 0)}`}
              <div className="mt-1.5 h-1.5 rounded-full bg-slate-100" aria-hidden>
                <div className="h-1.5 rounded-full bg-sky-700" style={{ width: `${Math.round((stage.progress ?? 0.15) * 100)}%` }} />
              </div>
            </div>
            <button type="button" className={secondary} onClick={reset}>
              Cancel
            </button>
          </div>
        )}

        {capture && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-start gap-3">
              {capture.image && <Preview src={capture.image.dataUrl} compact />}
              <div className="min-w-0 flex-1 basis-48 space-y-1">
                <h4 className="text-sm font-semibold text-slate-900">{capture.image ? 'Read on this device' : capture.origin === 'coupon' ? 'From the coupon book' : 'You typed'}</h4>
                <ReadSummary capture={capture} />
                <button type="button" className={`${secondary} mt-1`} onClick={reset}>
                  New photo
                </button>
              </div>
            </div>

            <div role="group" aria-label="What do you want to do?" className="grid gap-2 @regular:grid-cols-2">
              <ActionButton active={action === 'identify'} title="Identify this item" detail="Find it in your purchases or catalog and open its history." onClick={() => setAction('identify')} />
              <ActionButton
                active={action === 'adjust'}
                title="Check price adjustment"
                detail="Did you pay more in the last 30 days? See what you could get back."
                onClick={() => {
                  setAdjustItem(null)
                  setAction('adjust')
                }}
              />
            </div>

            {action === 'identify' && (
              <IdentifyPanel
                capture={capture}
                onCheckPrice={(itemNumber) => {
                  setAdjustItem(itemNumber)
                  setAction('adjust')
                }}
              />
            )}
            {action === 'adjust' && <AdjustmentPanel key={adjustItem ?? ''} capture={capture} itemNumber={adjustItem} onTracked={setTracked} />}
          </div>
        )}
      </Panel>

      <DealsPanel onCheck={fromDeal} />

      <TrackedAdjustments
        opportunities={tracked}
        error={trackedError}
        onChange={(o) => setTracked((all) => (all ?? []).map((x) => (x.lineId === o.lineId ? o : x)))}
      />
    </div>
  )
}

function Preview({ src, compact = false }: { src: string; compact?: boolean }) {
  return (
    <figure className={`flex shrink-0 justify-center rounded-lg border border-slate-200 bg-white p-2 ${compact ? '' : 'w-full'}`}>
      {/* Exactly the image that is analyzed (re-encoded, without metadata). */}
      <img src={src} alt="Your photo" className={`${compact ? 'max-h-28' : 'max-h-56'} w-auto max-w-full rounded object-contain`} />
    </figure>
  )
}

function ReadSummary({ capture }: { capture: Capture }) {
  const e = capture.evidence
  const facts = [
    e.numbers.length ? `numbers ${e.numbers.slice(0, 3).join(', ')}` : null,
    e.barcodes.length ? `${count(e.barcodes.length)} barcode${e.barcodes.length === 1 ? '' : 's'}` : null,
    capture.prices.length ? `price${capture.prices.length === 1 ? '' : 's'} ${capture.prices.slice(0, 3).map(money).join(', ')}` : null,
  ].filter(Boolean)
  return (
    <p className="text-xs break-words text-slate-600" data-testid="scan-read">
      {capture.image === null
        ? `“${capture.lines[0]}”`
        : facts.length
          ? facts.join(' · ')
          : capture.lines.length
            ? `${count(capture.lines.length)} line${capture.lines.length === 1 ? '' : 's'} of text, no item number or price`
            : 'No text or barcode could be read'}
    </p>
  )
}

function ActionButton({ active, title, detail, onClick }: { active: boolean; title: string; detail: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`min-h-11 rounded-lg border px-3 py-2.5 text-left ${active ? 'border-sky-700 bg-sky-50' : 'border-slate-300 bg-white hover:bg-slate-50'}`}
    >
      <span className="block text-sm font-semibold text-slate-900">{title}</span>
      <span className="block text-xs text-slate-600">{detail}</span>
    </button>
  )
}
