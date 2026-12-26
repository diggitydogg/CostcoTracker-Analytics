import { IDBFactory } from 'fake-indexeddb'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatasetBuilder, generateDataset } from '../../analytics/test/builder'
import type { Opportunity } from '../../analytics/adjustments/opportunityProtocol'
import type { AnalyticsExportV1 } from '../../domain/export/v1'
import type { ProductIdentity } from '../../analytics/products/identityProtocol'
import type { PhotoEvidence } from '../../analytics/products/photoMatch'
import { createOverridesStore } from '../../persistence/overridesStore'
import { mockAvailableWidth } from '../../test/resize'
import type { AdjustmentServices, CatalogEditor, DealServices, PhotoServices } from '../dashboard/context'
import type { Deal } from '../../analytics/deals/dealProtocol'
import { Dashboard } from '../dashboard/Dashboard'
import type { DeviceReader } from '../photo/deviceReader'
import type { OnDeviceRead } from '../photo/onDevice'
import { PhotoInputError } from '../photo/prepareImage'

const COMPACT = 375
const WIDE = 1180
const DATA_URL = 'data:image/jpeg;base64,QUJD'
const data = generateDataset({ receipts: 40, itemsPerReceipt: 4, returns: 3, adjustments: 2, seed: 7 })
const itemBy = (description: string) => data.items.find((i) => i.description === description)!

const aiEvidence = (over: Partial<PhotoEvidence>): PhotoEvidence => ({
  source: 'ai-vision',
  quality: 'ok',
  brand: null,
  productName: null,
  variant: null,
  size: null,
  productType: null,
  modelNumber: null,
  barcodes: [],
  numbers: [],
  visibleText: [],
  ...over,
})

let space: ReturnType<typeof mockAvailableWidth> | null = null
afterEach(() => {
  space?.restore()
  space = null
})

function setup(
  opts: { width?: number; read?: OnDeviceRead | Error; prepare?: Error; evidence?: PhotoEvidence | Error; identities?: Record<string, ProductIdentity>; data?: AnalyticsExportV1; today?: string; tracked?: Opportunity[]; cloud?: boolean; deals?: DealServices } = {},
) {
  space = mockAvailableWidth(opts.width ?? COMPACT)
  const device: DeviceReader = {
    prepare: vi.fn(async () => {
      if (opts.prepare) throw opts.prepare
      return { dataUrl: DATA_URL }
    }),
    read: vi.fn(async () => {
      if (opts.read instanceof Error) throw opts.read
      return opts.read ?? { lines: [], barcodes: [] }
    }),
    release: vi.fn(),
  }
  const photo: PhotoServices = {
    evidence: vi.fn(async () => {
      if (opts.evidence instanceof Error) throw opts.evidence
      return opts.evidence ?? aiEvidence({ quality: 'no-product' })
    }),
    search: vi.fn(async () => ({ searchConfigured: true, candidates: [] })),
    device,
  }
  const catalog: CatalogEditor = { confirm: vi.fn(async () => {}), update: vi.fn(async () => {}), remove: vi.fn(async () => {}) }
  const adjustments: AdjustmentServices = {
    list: vi.fn(async () => opts.tracked ?? []),
    track: vi.fn(async () => ({ tracked: [], opportunities: [] })),
    update: vi.fn(async (lineId, status) => ({ ...(opts.tracked ?? []).find((o) => o.lineId === lineId)!, status, resolvedAt: status === 'open' ? null : '2026-01-20T10:00:00.000Z' })),
  }
  const user = userEvent.setup()
  const cloud = opts.cloud ?? true
  render(
    <Dashboard
      data={opts.data ?? data}
      source={{ source: 'local-file' }}
      overridesStore={createOverridesStore(new IDBFactory())}
      today={opts.today ?? '2026-01-15'}
      {...(cloud ? { photo, catalog, adjustments } : {})}
      {...(cloud && opts.deals ? { deals: opts.deals } : {})}
      {...(opts.identities ? { productIdentities: opts.identities } : {})}
    />,
  )
  return { user, device, photo, catalog, adjustments }
}

type User = ReturnType<typeof userEvent.setup>
const openScan = async (user: User) => {
  await user.click(within(screen.getByRole('navigation', { name: 'Dashboard sections' })).getByRole('button', { name: 'Scan' }))
  return await screen.findByRole('region', { name: 'Scan' })
}
const choosePhoto = async (user: User, page: HTMLElement) => user.upload(within(page).getByLabelText('Choose a photo'), new File(['x'], 'IMG_0001.HEIC', { type: 'image/heic' }))
const identify = async (user: User, page: HTMLElement) => user.click(await within(page).findByRole('button', { name: /Identify this item/ }))
const checkPrice = async (user: User, page: HTMLElement) => user.click(await within(page).findByRole('button', { name: /Check price adjustment/ }))

describe('scan: one page — picture first, then choose what to do', () => {
  it('offers camera, library and typing; after a photo, shows what was read and both actions, with nothing chosen for the owner', async () => {
    const olive = itemBy('KS OLIVE OIL 2L')
    const { user, photo } = setup({ read: { lines: ['KIRKLAND SIGNATURE OLIVE OIL', `Item ${olive.itemNumber}`, '$12.99', '$0.19 / fl oz'], barcodes: [] } })
    const page = await openScan(user)
    expect(within(page).getByRole('button', { name: 'Take photo' })).toBeInTheDocument()
    expect(within(page).getByLabelText('Take a photo')).toHaveAttribute('capture', 'environment')
    expect(within(page).getByLabelText('Choose a photo')).not.toHaveAttribute('capture')
    await choosePhoto(user, page)
    expect(await within(page).findByTestId('scan-read')).toHaveTextContent(`numbers ${olive.itemNumber}`)
    expect(within(page).getByTestId('scan-read')).toHaveTextContent('prices $12.99, $0.19')
    const actions = within(page).getByRole('group', { name: 'What do you want to do?' })
    for (const b of within(actions).getAllByRole('button')) expect(b).toHaveAttribute('aria-pressed', 'false')
    expect(within(page).queryByRole('list', { name: 'Matching items' })).not.toBeInTheDocument()
    expect(photo.evidence).not.toHaveBeenCalled()
    await user.click(within(page).getByRole('button', { name: 'New photo' }))
    expect(within(page).getByRole('button', { name: 'Take photo' })).toBeInTheDocument()
  })

  it('works without the cloud: on-device scanning, no AI and no tracking', async () => {
    const { user } = setup({ cloud: false })
    const page = await openScan(user)
    await user.type(within(page).getByLabelText(/Or type the item number/), itemBy('KS LARGE EGGS 24 CT').itemNumber)
    await user.click(within(page).getByRole('button', { name: 'Continue' }))
    await identify(user, page)
    expect(await within(page).findByText('This looks like your item')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Tracked price adjustments' })).not.toBeInTheDocument()
  })
})

describe('identify: deterministic evidence first', () => {
  it('an item number read on the device identifies the item with no AI and no search, and opens its detail', async () => {
    const olive = itemBy('KS OLIVE OIL 2L')
    const { user, photo, device } = setup({ read: { lines: ['KIRKLAND SIGNATURE', 'OLIVE OIL', `Item ${olive.itemNumber}`], barcodes: [] } })
    const page = await openScan(user)
    await choosePhoto(user, page)
    await identify(user, page)
    expect(await within(page).findByText('This looks like your item')).toBeInTheDocument()
    expect(photo.evidence).not.toHaveBeenCalled()
    expect(photo.search).not.toHaveBeenCalled()
    expect(within(page).queryByRole('button', { name: 'Analyze photo with AI' })).not.toBeInTheDocument()
    const card = within(within(page).getByRole('list', { name: 'Matching items' })).getAllByRole('article')[0]!
    expect(card).toHaveTextContent(`Item #${olive.itemNumber}`)
    expect(card).toHaveTextContent('Strong match · 97%')
    expect(card).toHaveTextContent(/Bought \d+ times?/)
    await user.click(within(card).getByRole('button', { name: /This is it: open/ }))
    expect(await screen.findByTestId('photo-match-note')).toHaveTextContent('Opened from your photo: you confirmed this match (strong match, 97%).')
    expect(screen.getByTestId('detail')).toHaveAttribute('data-presentation', 'sheet')
    // The Scan page stays as it was underneath.
    expect(within(page).getByTestId('scan-read')).toBeInTheDocument()
    expect(device.release).not.toHaveBeenCalled()
  })

  it('at a split-capable width the matched item opens in the docked pane, beside the Scan page', async () => {
    const olive = itemBy('KS OLIVE OIL 2L')
    const { user } = setup({ width: WIDE, read: { lines: [`ITEM ${olive.itemNumber}`], barcodes: [] } })
    const page = await openScan(user)
    await choosePhoto(user, page)
    await identify(user, page)
    await user.click(await within(page).findByRole('button', { name: /This is it: open/ }))
    expect(screen.getByTestId('detail')).toHaveAttribute('data-presentation', 'pane')
    expect(screen.getByRole('region', { name: 'Scan' })).toBeInTheDocument()
  })

  it('a typed item number works without a photo', async () => {
    const eggs = itemBy('KS LARGE EGGS 24 CT')
    const { user, device } = setup()
    const page = await openScan(user)
    await user.type(within(page).getByLabelText(/Or type the item number/), eggs.itemNumber)
    await user.click(within(page).getByRole('button', { name: 'Continue' }))
    expect(within(page).getByTestId('scan-read')).toHaveTextContent(`“${eggs.itemNumber}”`)
    await identify(user, page)
    expect(await within(page).findByText('This looks like your item')).toBeInTheDocument()
    expect(device.prepare).not.toHaveBeenCalled()
  })
})

describe('identify: AI only on request, then search', () => {
  it('when the device cannot identify the item, the owner may send the photo — only the photo — to AI', async () => {
    const { user, photo } = setup({ read: { lines: ['NET WT'], barcodes: [] }, evidence: aiEvidence({ brand: 'Kirkland Signature', productName: 'Olive Oil', size: '2 L', visibleText: ['OLIVE OIL'] }) })
    const page = await openScan(user)
    await choosePhoto(user, page)
    await identify(user, page)
    expect(await within(page).findByText('No match in your purchases')).toBeInTheDocument()
    expect(photo.evidence).not.toHaveBeenCalled()
    await user.click(within(page).getByRole('button', { name: 'Analyze photo with AI' }))
    expect(photo.evidence).toHaveBeenCalledWith(DATA_URL)
    expect(await within(page).findByText('A few possible matches — choose the right one')).toBeInTheDocument()
    expect(within(page).getByText(/described by AI in your Cloudflare account/)).toBeInTheDocument()
    const cards = within(page).getAllByRole('article')
    expect(cards.length).toBeGreaterThan(1)
    for (const c of cards) expect(c).toHaveTextContent('KS OLIVE OIL 2L')
    expect(photo.search).not.toHaveBeenCalled()
  })

  it('a product not in the purchases is searched with generic product text only and shown as "not in your purchases"', async () => {
    const { user, photo } = setup({ read: { lines: [], barcodes: [] }, evidence: aiEvidence({ brand: 'Acme', productName: 'Garden Hose Reel', variant: 'Green', visibleText: ['ACME'] }) })
    vi.mocked(photo.search).mockResolvedValue({ searchConfigured: true, candidates: [{ itemNumber: '9876543', title: 'Acme Garden Hose Reel, Green', basis: 'costco-specialist' }] })
    const page = await openScan(user)
    await choosePhoto(user, page)
    expect(await within(page).findByTestId('scan-read')).toHaveTextContent('No text or barcode could be read')
    await identify(user, page)
    await user.click(await within(page).findByRole('button', { name: 'Analyze photo with AI' }))
    await waitFor(() => expect(photo.search).toHaveBeenCalledWith({ brand: 'Acme', productName: 'Garden Hose Reel', variant: 'Green' }))
    const card = await within(page).findByRole('article')
    expect(card).toHaveTextContent('Acme Garden Hose Reel, Green')
    expect(card).toHaveTextContent('Not in your purchases.')
    expect(within(card).queryByRole('button')).not.toBeInTheDocument()
  })

  it('failures are recoverable: unsupported photo, AI error', async () => {
    const bad = setup({ prepare: new PhotoInputError('unsupported', 'That file is not a photo. Choose a JPEG, PNG, WebP or HEIC image.') })
    let page = await openScan(bad.user)
    await choosePhoto(bad.user, page)
    expect(await within(page).findByRole('alert')).toHaveTextContent('That file is not a photo')
    expect(within(page).getByRole('button', { name: 'Choose photo' })).toBeInTheDocument()
    document.body.innerHTML = ''
    space?.restore()

    const failing = setup({ read: { lines: [], barcodes: [] }, evidence: new Error('The photo could not be analyzed right now.') })
    page = await openScan(failing.user)
    await choosePhoto(failing.user, page)
    await identify(failing.user, page)
    await failing.user.click(await within(page).findByRole('button', { name: 'Analyze photo with AI' }))
    expect(await within(page).findByText(/Photo analysis failed: The photo could not be analyzed right now/)).toBeInTheDocument()
    expect(within(page).getByRole('button', { name: 'New photo' })).toBeInTheDocument()
  })
})

describe('identify: confirmation never overwrites an identity', () => {
  it('an item without an identity can be saved through the owner-confirmed workflow; owner-confirmed items cannot be', async () => {
    const soap = itemBy('KS DISH SOAP PODS')
    const shampoo = itemBy('KS SHAMPOO 2 PK')
    const owner: ProductIdentity = {
      itemNumber: shampoo.itemNumber,
      status: 'resolved',
      receiptDescription: 'KS SHAMPOO 2 PK',
      canonicalName: 'Kirkland Signature Shampoo, 2-pack',
      brand: 'Kirkland Signature',
      productType: 'shampoo',
      confidence: 1,
      basis: 'owner-confirmed',
      method: 'owner',
      resolvedAt: '2026-01-01T00:00:00.000Z',
    }
    const { user, catalog } = setup({ read: { lines: [`#${soap.itemNumber}`, `#${shampoo.itemNumber}`], barcodes: [] }, identities: { [shampoo.itemNumber]: owner } })
    const page = await openScan(user)
    await choosePhoto(user, page)
    await identify(user, page)
    const cards = await within(page).findAllByRole('article')
    const soapCard = cards.find((c) => c.textContent?.includes(soap.itemNumber))!
    const shampooCard = cards.find((c) => c.textContent?.includes(shampoo.itemNumber))!
    expect(within(shampooCard).getByText('Owner confirmed')).toBeInTheDocument()
    expect(within(shampooCard).queryByRole('button', { name: /Save .* as my product identity/ })).not.toBeInTheDocument()
    await user.click(within(soapCard).getByRole('button', { name: /Save .* as my product identity/ }))
    const form = within(page).getByRole('form', { name: /Product identity for/ })
    await user.clear(within(form).getByLabelText('Product name (required)'))
    await user.type(within(form).getByLabelText('Product name (required)'), 'Kirkland Signature Dish Soap Pods')
    await user.click(within(form).getByRole('button', { name: 'Save to my catalog' }))
    expect(catalog.confirm).toHaveBeenCalledWith(soap.itemNumber, 'KS DISH SOAP PODS', { canonicalName: 'Kirkland Signature Dish Soap Pods', brand: null, productType: null })
    expect(catalog.update).not.toHaveBeenCalled()
    expect(await screen.findByTestId('photo-match-note')).toBeInTheDocument()
  })
})

// A small dataset with known purchases of one item, relative to TODAY.
const TODAY = '2026-12-26'
const OIL = '9400001'
function oilData() {
  const b = new DatasetBuilder()
  b.buy('2026-12-20', OIL, 1699, 2, { description: 'SYN OLIVE OIL 2L', warehouse: 'SYNTHETIC NORTH' })
  b.buy('2026-12-01', OIL, 1499, 1, { description: 'SYN OLIVE OIL 2L', warehouse: 'SYNTHETIC NORTH' })
  b.buy('2026-11-01', OIL, 1899, 1, { description: 'SYN OLIVE OIL 2L', warehouse: 'SYNTHETIC NORTH' }) // outside 30 days
  b.buy('2026-12-22', OIL, 1899, 1, { description: 'SYN OLIVE OIL 2L', source: 'online', warehouse: null })
  b.buy('2026-12-21', '9400002', 999, 1, { description: 'SYN PAPER TOWELS' })
  return b.build()
}
const opp = (over: Partial<Opportunity>): Opportunity => ({
  lineId: 'x',
  itemNumber: OIL,
  description: 'SYN OLIVE OIL 2L',
  purchaseDate: '2026-12-20',
  sourceType: 'warehouse',
  warehouse: 'SYNTHETIC NORTH',
  quantity: 2,
  paidUnitCents: 1699,
  priceNowCents: 1299,
  priceSource: 'photo',
  purchaseLimit: null,
  qualifyingQuantity: 2,
  savingsCents: 800,
  deadline: '2027-01-19',
  status: 'open',
  createdAt: '2026-12-26T10:00:00.000Z',
  updatedAt: '2026-12-26T10:00:00.000Z',
  resolvedAt: null,
  ...over,
})

describe('price adjustment: from a photo of a shelf tag or sale sign', () => {
  it('the item comes from the photo and the owner picks the price read on the tag; every purchase is explained', async () => {
    const { user, adjustments } = setup({ data: oilData(), today: TODAY, read: { lines: ['SYN OLIVE OIL 2L', `${OIL}`, '$12.99', '$0.19 / fl oz'], barcodes: [] } })
    const page = await openScan(user)
    await choosePhoto(user, page)
    await checkPrice(user, page)
    // The only matching item is chosen; the price is not chosen for the owner.
    expect(within(page).getByRole('radio', { name: /SYN OLIVE OIL 2L/ })).toBeChecked()
    expect(within(page).getByText('Choose the price now, or type it.')).toBeInTheDocument()
    await user.click(within(page).getByRole('radio', { name: '$12.99' }))
    expect(await within(page).findByRole('heading', { name: 'You could ask for about $10.00 back' })).toBeInTheDocument()
    const rows = within(within(page).getByRole('list', { name: 'Purchases checked' })).getAllByRole('listitem')
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/Dec 22, 2026.*online order — a warehouse price does not apply.*Not eligible/),
      expect.stringMatching(/Dec 20, 2026.*Paid \$16\.99 each × 2 · ask by Jan 19, 2027 \(25 days left\).*\$8\.00/),
      expect.stringMatching(/Dec 1, 2026.*Paid \$14\.99 each × 1 · ask by Dec 31, 2026 \(6 days left\).*\$2\.00/),
      expect.stringMatching(/Nov 1, 2026.*bought more than 30 days ago.*Not eligible/),
    ])
    // Each purchase drills to its receipt.
    await user.click(within(rows[1]!).getByRole('button', { name: 'Receipt' }))
    expect(await screen.findByTestId('detail')).toBeInTheDocument()
    await user.keyboard('{Escape}')

    vi.mocked(adjustments.track).mockResolvedValue({ tracked: [opp({ lineId: 'a' }), opp({ lineId: 'b', purchaseDate: '2026-12-01', savingsCents: 200 })], opportunities: [opp({ lineId: 'a' }), opp({ lineId: 'b', purchaseDate: '2026-12-01', savingsCents: 200, deadline: '2026-12-31' })] })
    await user.click(within(page).getByRole('button', { name: 'Track until I claim it' }))
    expect(adjustments.track).toHaveBeenCalledWith({ itemNumber: OIL, priceNowCents: 1299, limit: null, source: 'photo', today: TODAY })
    expect(await within(page).findByText('Tracking 2 purchases below, in your cloud.')).toBeInTheDocument()
    const tracked = screen.getByRole('region', { name: 'Tracked price adjustments' })
    expect(within(tracked).getByRole('list', { name: 'Open price adjustments' }).children).toHaveLength(2)
    expect(tracked).toHaveTextContent('2 open, about $10.00')
  })

  it('a typed item and price, with a purchase limit; nothing qualifies when the price is not lower', async () => {
    const { user } = setup({ data: oilData(), today: TODAY })
    const page = await openScan(user)
    await user.type(within(page).getByLabelText(/Or type the item number/), 'olive oil sale')
    await user.click(within(page).getByRole('button', { name: 'Continue' }))
    await checkPrice(user, page)
    await user.type(within(page).getByLabelText('Price now'), '15.99')
    // The text matched one item the owner bought, so it is chosen; another item number can still be typed.
    expect(within(page).getByRole('radio', { name: /SYN OLIVE OIL 2L/ })).toBeChecked()
    expect(await within(page).findByText('You could ask for about $2.00 back')).toBeInTheDocument()
    await user.clear(within(page).getByRole('textbox', { name: 'Price now' }))
    await user.type(within(page).getByRole('textbox', { name: 'Price now' }), '19.99')
    expect(await within(page).findByText(/No price adjustment for SYN OLIVE OIL 2L at \$19\.99/)).toBeInTheDocument()
    expect(within(page).queryByRole('button', { name: 'Track until I claim it' })).not.toBeInTheDocument()
    await user.clear(within(page).getByRole('textbox', { name: 'Price now' }))
    await user.type(within(page).getByRole('textbox', { name: 'Price now' }), '9.99')
    await user.type(within(page).getByLabelText(/Purchase limit/), '1')
    // Limit 1: only the newest warehouse purchase's first unit counts.
    expect(await within(page).findByText('You could ask for about $7.00 back')).toBeInTheDocument()
    expect(within(page).getByText(/1 within the limit/)).toBeInTheDocument()
  })

  it('from Identify, “Check price adjustment” carries the chosen item over', async () => {
    const { user } = setup({ data: oilData(), today: TODAY, read: { lines: [`ITEM ${OIL}`, '12.99'], barcodes: [] } })
    const page = await openScan(user)
    await choosePhoto(user, page)
    await identify(user, page)
    await user.click(await within(page).findByRole('button', { name: /Check a price adjustment for/ }))
    expect(within(page).getByRole('button', { name: /Check price adjustment/ })).toHaveAttribute('aria-pressed', 'true')
    expect(within(page).getByRole('radio', { name: /SYN OLIVE OIL 2L/ })).toBeChecked()
  })
})

describe('tracked price adjustments', () => {
  it('lists open ones by deadline with totals, and the owner ticks them off', async () => {
    const tracked = [
      opp({ lineId: 'late', deadline: '2027-01-19', savingsCents: 800 }),
      opp({ lineId: 'soon', deadline: '2026-12-31', purchaseDate: '2026-12-01', savingsCents: 200 }),
      opp({ lineId: 'gone', deadline: '2026-12-01', purchaseDate: '2026-11-01', savingsCents: 300 }),
      opp({ lineId: 'done', status: 'claimed', resolvedAt: '2026-12-24T10:00:00.000Z', savingsCents: 500 }),
    ]
    const { user, adjustments } = setup({ data: oilData(), today: TODAY, tracked })
    await openScan(user)
    const panel = await screen.findByRole('region', { name: 'Tracked price adjustments' })
    expect(await within(panel).findByText(/2 open, about \$10\.00 · claimed so far \$5\.00 \(1\)/)).toBeInTheDocument()
    const open = within(within(panel).getByRole('list', { name: 'Open price adjustments' })).getAllByRole('listitem')
    expect(open[0]).toHaveTextContent('Ask by Dec 31, 2026 · 6 days left')
    expect(open[0]).toHaveTextContent('no longer in your synced data')
    await user.click(within(open[0]!).getByRole('button', { name: /Mark .* claimed/ }))
    expect(adjustments.update).toHaveBeenCalledWith('soon', 'claimed')
    expect(await within(panel).findByText(/1 open, about \$8\.00 · claimed so far \$7\.00 \(2\)/)).toBeInTheDocument()
    await user.click(within(panel).getByRole('button', { name: /Show claimed, dismissed and expired \(3\)/ }))
    const resolved = within(panel).getByRole('list', { name: 'Resolved price adjustments' })
    expect(resolved).toHaveTextContent('Window ended Dec 1, 2026')
  })
})

// ── Coupon-book deals ────────────────────────────────────────────────────────
const BOOK = 'https://www.costcoinsider.com/example-january-2027-coupon-book/'
const P1 = 'https://www.costcoinsider.com/wp-content/uploads/2026/12/Example-Page-1.jpg'
const P2 = 'https://www.costcoinsider.com/wp-content/uploads/2026/12/Example-Page-2.jpg'
const saved = (itemNumber: string, over: Partial<Deal> = {}): Deal => ({
  pageUrl: P1,
  postUrl: BOOK,
  title: 'Example January 2027 Coupon Book',
  itemNumber,
  productText: 'Synthetic product',
  amountOffCents: null,
  yourCostCents: null,
  limit: null,
  validFrom: '2026-12-21',
  validTo: '2027-01-18',
  ...over,
})
/** Synthetic OCR words for one coupon: "$4 OFF", "Item <n>", "LIMIT 2". */
const ocrCoupon = (itemNumber: string) => [
  { words: [{ text: '$4', x0: 20, y0: 20, x1: 40, y1: 40 }, { text: 'OFF', x0: 48, y0: 20, x1: 78, y1: 40 }, { text: 'Synthetic', x0: 86, y0: 20, x1: 176, y1: 40 }] },
  { words: [{ text: 'Item', x0: 20, y0: 60, x1: 60, y1: 80 }, { text: itemNumber, x0: 68, y0: 60, x1: 138, y1: 80 }] },
  { words: [{ text: 'LIMIT', x0: 20, y0: 90, x1: 70, y1: 110 }, { text: '2', x0: 78, y0: 90, x1: 88, y1: 110 }] },
]
function dealServices(initial: Deal[], opts: { failPage?: string } = {}) {
  let all = [...initial]
  const services = {
    list: vi.fn(async () => all),
    books: vi.fn(async () => [
      { postUrl: BOOK, title: 'Example January 2027 Coupon Book', kind: 'book' as const, validFrom: '2026-12-21', validTo: '2027-01-18', pages: [{ url: P1, read: false }, { url: P2, read: false }] },
    ]),
    pageImage: vi.fn(async (url: string) => {
      if (url === opts.failPage) throw new Error('Costco Insider could not be reached. Try again later.')
      return new Blob(['img'], { type: 'image/jpeg' })
    }),
    savePage: vi.fn(async (req: { pageUrl: string; offers: { itemNumbers: string[]; amountOffCents: number | null; limit: number | null }[] }) => {
      const added = req.offers.flatMap((o) => o.itemNumbers.map((n) => saved(n, { pageUrl: req.pageUrl, amountOffCents: o.amountOffCents, limit: o.limit })))
      all = [...all, ...added]
      return { saved: added.length, deals: all }
    }),
    reader: { read: vi.fn(async () => ocrCoupon('9400002')), release: vi.fn() },
  }
  return services satisfies DealServices
}

describe('coupon-book deals', () => {
  it('shows saved deals matched to purchases without contacting the site, and a deal opens the price-adjustment check', async () => {
    const deals = dealServices([saved(OIL, { yourCostCents: 1299, amountOffCents: 400 }), saved('9400002', { amountOffCents: 200 }), saved('8888888', { yourCostCents: 100 })])
    const { user, adjustments } = setup({ data: oilData(), today: TODAY, deals })
    const page = await openScan(user)
    const panel = screen.getByRole('region', { name: 'Coupon book deals' })
    expect(await within(panel).findByTestId('deals-summary')).toHaveTextContent('3 item numbers on sale; 2 you have bought.')
    expect(deals.books).not.toHaveBeenCalled()
    expect(deals.pageImage).not.toHaveBeenCalled()

    const claim = within(within(panel).getByRole('region', { name: 'Price adjustments you may be able to claim' })).getAllByRole('listitem')
    expect(claim).toHaveLength(1)
    expect(claim[0]).toHaveTextContent(/SYN OLIVE OIL 2L #9400001.*up to \$10\.00 back/)
    expect(claim[0]).toHaveTextContent('$4.00 off, your cost $12.99 · until Jan 18, 2027')
    expect(within(claim[0]!).getByRole('link', { name: 'this page' })).toHaveAttribute('href', P1)
    expect(within(claim[0]!).getByRole('link', { name: 'Example January 2027 Coupon Book' })).toHaveAttribute('href', BOOK)
    expect(claim[0]).toHaveTextContent('Read automatically from')
    // Bought after the coupon started (may already have had it): listed to buy again, no estimate.
    const again = within(within(panel).getByRole('region', { name: 'On sale: things you have bought' })).getAllByRole('listitem')
    expect(again.map((li) => li.textContent)).toEqual([expect.stringMatching(/SYN PAPER TOWELS #9400002.*\$2\.00 off · until Jan 18, 2027 · bought 1 time, last Dec 21, 2026/)])

    await user.click(within(claim[0]!).getByRole('button', { name: 'Check price adjustment' }))
    expect(within(page).getByText('From the coupon book')).toBeInTheDocument()
    expect(within(page).getByRole('radio', { name: /SYN OLIVE OIL 2L/ })).toBeChecked()
    await user.click(within(page).getByRole('radio', { name: '$12.99' }))
    expect(await within(page).findByRole('heading', { name: 'You could ask for about $10.00 back' })).toBeInTheDocument()
    await user.click(within(page).getByRole('button', { name: 'Track until I claim it' }))
    expect(adjustments.track).toHaveBeenCalledWith({ itemNumber: OIL, priceNowCents: 1299, limit: null, source: 'coupon', today: TODAY })
  })

  it('reads new pages only when asked: each page is fetched by the cloud, read on the device, and only the facts are saved', async () => {
    const deals = dealServices([])
    const { user } = setup({ data: oilData(), today: TODAY, deals })
    await openScan(user)
    const panel = screen.getByRole('region', { name: 'Coupon book deals' })
    expect(await within(panel).findByText(/No deals saved yet/)).toBeInTheDocument()
    await user.click(within(panel).getByRole('button', { name: 'Check for coupon books' }))
    expect(await within(panel).findByText(/0 of 2 pages read/)).toBeInTheDocument()
    await user.click(within(panel).getByRole('button', { name: 'Read 2 new pages' }))
    expect(await within(panel).findByText('Read 2 pages: 2 item numbers saved.')).toBeInTheDocument()
    expect(deals.pageImage.mock.calls.map((c) => c[0])).toEqual([P1, P2])
    expect(deals.reader.read).toHaveBeenCalledTimes(2)
    expect(deals.savePage).toHaveBeenCalledWith({ pageUrl: P1, offers: [{ itemNumbers: ['9400002'], productText: 'Synthetic', amountOffCents: 400, yourCostCents: null, limit: 2 }] })
    expect(within(panel).getByText(/2 of 2 pages read/)).toBeInTheDocument()
    expect(within(panel).queryByRole('button', { name: /new page/ })).not.toBeInTheDocument()
    expect(within(panel).getByTestId('deals-summary')).toHaveTextContent('1 item numbers on sale; 1 you have bought.')
  })

  it('a failed page stops the reading; pages read so far are kept and the rest can be read later', async () => {
    const deals = dealServices([], { failPage: P2 })
    const { user } = setup({ data: oilData(), today: TODAY, deals })
    await openScan(user)
    const panel = screen.getByRole('region', { name: 'Coupon book deals' })
    await user.click(await within(panel).findByRole('button', { name: 'Check for coupon books' }))
    await user.click(await within(panel).findByRole('button', { name: 'Read 2 new pages' }))
    expect(await within(panel).findByRole('alert')).toHaveTextContent('Costco Insider could not be reached. Try again later. The pages read so far are saved; the rest can be read later.')
    expect(deals.savePage).toHaveBeenCalledTimes(1)
    expect(within(panel).getByRole('button', { name: 'Read 1 new page' })).toBeInTheDocument()
  })

  it('is not shown without the cloud', async () => {
    const { user } = setup({ data: oilData(), today: TODAY, cloud: false, deals: dealServices([]) })
    await openScan(user)
    expect(screen.queryByRole('region', { name: 'Coupon book deals' })).not.toBeInTheDocument()
  })
})
