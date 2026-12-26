import { useEffect, useMemo, useRef, useState } from 'react'
import { parseCouponPage } from '../../analytics/deals/couponPage'
import { matchDeals, type DealMatch } from '../../analytics/deals/dealMatch'
import type { CouponBookStatus, Deal } from '../../analytics/deals/dealProtocol'
import { useDashboard } from '../dashboard/context'
import { count, date, money, share } from '../dashboard/format'
import { Panel } from '../dashboard/ui'
import { primary, secondary, useAdjustmentLines } from '../scan/scanShared'
import { browserCouponPageReader } from './readCouponPage'

type Reading = { done: number; total: number; progress: number }

const BUY_AGAIN_SHOWN = 8

/**
 * Coupon-book deals (cloud mode): current Costco coupon books from the public
 * Costco Insider feed, read on this device and matched to the owner's own
 * purchases. Nothing is fetched until the owner presses a button; the cloud
 * then fetches the feed and each unread page once, with no user data, and
 * the page is read here and not kept. Only the deal facts are saved.
 */
export function DealsPanel({ onCheck }: { onCheck: (itemNumber: string, priceNowCents: number | null) => void }) {
  const { deals: services, today, s } = useDashboard()
  const reader = services?.reader ?? browserCouponPageReader
  const lines = useAdjustmentLines()
  const [deals, setDeals] = useState<Deal[] | null>(null)
  const [books, setBooks] = useState<CouponBookStatus[] | null>(null)
  const [busy, setBusy] = useState<'books' | null>(null)
  const [reading, setReading] = useState<Reading | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const cancelRef = useRef(false)

  useEffect(() => {
    if (!services) return
    let live = true
    services.list().then(
      (d) => live && setDeals(d),
      (e: unknown) => live && (setDeals([]), setError(e instanceof Error ? e.message : 'Saved deals could not be loaded.')),
    )
    return () => {
      live = false
    }
  }, [services])
  useEffect(() => () => reader.release(), [reader])

  const matches = useMemo(() => (deals ? matchDeals(deals, lines, today) : null), [deals, lines, today])
  if (!services) return null

  const unread = (books ?? []).flatMap((b) => b.pages.filter((p) => !p.read).map((p) => ({ book: b, url: p.url })))

  const checkBooks = async () => {
    setBusy('books')
    setError(null)
    setMessage(null)
    try {
      const found = await services.books()
      setBooks(found)
      if (found.length === 0) setMessage('No current or upcoming coupon book was found in the feed.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Coupon books could not be checked. Try again.')
    } finally {
      setBusy(null)
    }
  }

  const readPages = async () => {
    const todo = unread
    if (todo.length === 0) return
    cancelRef.current = false
    setError(null)
    setMessage(null)
    let saved = 0
    let done = 0
    for (const { url } of todo) {
      if (cancelRef.current) break
      setReading({ done, total: todo.length, progress: 0 })
      try {
        const image = await services.pageImage(url)
        const ocr = await reader.read(image, (p) => setReading({ done, total: todo.length, progress: p }))
        const offers = parseCouponPage(ocr).map((o) => ({
          itemNumbers: o.itemNumbers.slice(0, 12),
          productText: o.productText,
          amountOffCents: o.amountOffCents,
          yourCostCents: o.yourCostCents,
          limit: o.limit,
        }))
        const res = await services.savePage({ pageUrl: url, offers: offers.slice(0, 80) })
        saved += res.saved
        setDeals(res.deals)
        setBooks((bs) => bs?.map((b) => ({ ...b, pages: b.pages.map((p) => (p.url === url ? { ...p, read: true } : p)) })) ?? bs)
      } catch (e) {
        setError(`${e instanceof Error ? e.message : 'A page could not be read.'} The pages read so far are saved; the rest can be read later.`)
        break
      }
      done++
    }
    setReading(null)
    setMessage(`Read ${count(done)} page${done === 1 ? '' : 's'}: ${count(saved)} item number${saved === 1 ? '' : 's'} saved.`)
  }

  const nameOf = (m: DealMatch) => {
    const it = s.items.byItemNumber.get(m.itemNumber)
    return it?.identity?.canonicalName ?? it?.descriptions[0] ?? m.description
  }

  const adjust = matches?.adjustments ?? []
  const again = matches?.buyAgain ?? []
  const shownAgain = showAll ? again : again.slice(0, BUY_AGAIN_SHOWN)

  return (
    <Panel
      title="Coupon book deals"
      subtitle="Current Costco coupon books, read on this device and matched to what you buy. Every deal links to its page so you can check it."
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={secondary} onClick={() => void checkBooks()} disabled={busy !== null || reading !== null}>
            {busy === 'books' ? 'Checking…' : 'Check for coupon books'}
          </button>
          {unread.length > 0 && !reading && (
            <button type="button" className={primary} onClick={() => void readPages()}>
              Read {count(unread.length)} new page{unread.length === 1 ? '' : 's'}
            </button>
          )}
          {reading && (
            <button
              type="button"
              className={secondary}
              onClick={() => {
                cancelRef.current = true
              }}
            >
              Stop after this page
            </button>
          )}
        </div>

        {books && books.length > 0 && (
          <ul className="space-y-1 text-sm text-slate-700">
            {books.map((b) => {
              const read = b.pages.filter((p) => p.read).length
              return (
                <li key={b.postUrl}>
                  <a href={b.postUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-sky-800 underline">
                    {b.title}
                  </a>{' '}
                  · {date(b.validFrom)} – {date(b.validTo)} · {count(read)} of {count(b.pages.length)} pages read
                </li>
              )
            })}
          </ul>
        )}

        {reading && (
          <div role="status" aria-live="polite" className="text-sm text-slate-700">
            Reading page {count(reading.done + 1)} of {count(reading.total)} on this device… {share(reading.progress, 0)}
            <div className="mt-1.5 h-1.5 rounded-full bg-slate-100" aria-hidden>
              <div className="h-1.5 rounded-full bg-sky-700" style={{ width: `${Math.round(((reading.done + reading.progress) / reading.total) * 100)}%` }} />
            </div>
          </div>
        )}
        {message && (
          <p role="status" className="text-sm text-slate-700">
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
            {error}
          </p>
        )}

        <p className="max-w-readable text-xs text-slate-600">
          Your cloud fetches the books from costcoinsider.com only when you press a button, and sends nothing about you. Each page is fetched once, read on this device and
          not kept; only the deals are saved. Amounts are read automatically, so check them on the page before you rely on them.
        </p>

        {deals === null ? (
          <p className="text-sm text-slate-600">Loading saved deals…</p>
        ) : deals.length === 0 ? (
          <p className="text-sm text-slate-600">No deals saved yet. Check for coupon books to read the current one.</p>
        ) : (
          <>
            <p className="text-sm text-slate-700" data-testid="deals-summary">
              {count(new Set(deals.map((d) => d.itemNumber)).size)} item numbers on sale; {count(adjust.length + again.length)} you have bought.
            </p>

            <section aria-labelledby="deals-adjust" className="space-y-2">
              <h4 id="deals-adjust" className="text-sm font-semibold text-slate-900">
                Price adjustments you may be able to claim
              </h4>
              {adjust.length === 0 ? (
                <p className="text-sm text-slate-600">None: nothing you bought in the last 30 days is cheaper in a current coupon book.</p>
              ) : (
                <ul className="space-y-2">
                  {adjust.map((m) => (
                    <li key={m.itemNumber} className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3 text-sm">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                        <span className="font-medium text-slate-900">
                          {nameOf(m)} <span className="font-normal text-slate-500">#{m.itemNumber}</span>
                        </span>
                        <span className="font-semibold text-emerald-800">
                          {m.priceIsEstimate ? 'about ' : 'up to '}
                          {money(m.savingsCents)} back
                        </span>
                      </div>
                      <p className="mt-1 text-slate-700">
                        <DealTerms deal={m.deal} today={today} /> · paid {money(m.checks[0]?.line.unitPriceCents)} on {date(m.checks[0]?.line.date)}
                        {m.priceIsEstimate && <> · price now estimated at {money(m.priceNowCents)}</>} · ask by {date(m.checks.map((c) => c.deadline!).sort()[0])}
                      </p>
                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <button type="button" className={secondary} onClick={() => onCheck(m.itemNumber, m.priceNowCents)}>
                          Check price adjustment
                        </button>
                        <SourceLink deal={m.deal} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section aria-labelledby="deals-again" className="space-y-2">
              <h4 id="deals-again" className="text-sm font-semibold text-slate-900">
                On sale: things you have bought
              </h4>
              {again.length === 0 ? (
                <p className="text-sm text-slate-600">None of the saved deals are for items you have bought.</p>
              ) : (
                <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {shownAgain.map((m) => (
                    <li key={m.itemNumber} className="p-3 text-sm">
                      <div className="font-medium text-slate-900">
                        {nameOf(m)} <span className="font-normal text-slate-500">#{m.itemNumber}</span>
                      </div>
                      <p className="mt-0.5 text-slate-700">
                        <DealTerms deal={m.deal} today={today} /> · bought {count(m.purchases)} time{m.purchases === 1 ? '' : 's'}
                        {m.lastPurchaseDate && <>, last {date(m.lastPurchaseDate)}</>}
                      </p>
                      <SourceLink deal={m.deal} />
                    </li>
                  ))}
                </ul>
              )}
              {again.length > BUY_AGAIN_SHOWN && (
                <button type="button" className={secondary} onClick={() => setShowAll((v) => !v)}>
                  {showAll ? 'Show fewer' : `Show all ${count(again.length)}`}
                </button>
              )}
            </section>
          </>
        )}
      </div>
    </Panel>
  )
}

function DealTerms({ deal, today }: { deal: Deal; today: string }) {
  const amount = deal.amountOffCents !== null ? `${money(deal.amountOffCents)} off` : deal.yourCostCents !== null ? null : 'amount not read, see the page'
  const parts = [amount, deal.yourCostCents !== null ? `your cost ${money(deal.yourCostCents)}` : null, deal.limit ? `limit ${deal.limit}` : null].filter(Boolean)
  const when = deal.validFrom > today ? `starts ${date(deal.validFrom)}` : `until ${date(deal.validTo)}`
  return (
    <>
      {parts.join(', ')} · {when}
    </>
  )
}

function SourceLink({ deal }: { deal: Deal }) {
  return (
    <span className="text-xs text-slate-600">
      Read automatically from{' '}
      <a href={deal.pageUrl} target="_blank" rel="noopener noreferrer" className="text-sky-800 underline">
        this page
      </a>{' '}
      of{' '}
      <a href={deal.postUrl} target="_blank" rel="noopener noreferrer" className="text-sky-800 underline">
        {deal.title}
      </a>
    </span>
  )
}
