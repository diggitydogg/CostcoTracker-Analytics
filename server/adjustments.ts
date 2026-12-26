/**
 * Tracked price-adjustment opportunities (owner-only). The server never trusts
 * client amounts: it reads the synced purchases of the item from D1 and runs
 * the same pure check as the Scan page (checkPriceAdjustment), then stores one
 * row per qualifying purchase line. Re-tracking a line at a lower price
 * improves an open opportunity; claimed and dismissed ones are left alone.
 */
import { checkPriceAdjustment, type AdjustmentLine } from '../src/analytics/adjustments/priceAdjustment'
import type { Opportunity, OpportunityStatus, TrackOpportunityRequest } from '../src/analytics/adjustments/opportunityProtocol'
import type { SqlDatabase } from './db'
import { ApiError } from './http'

type Row = {
  line_id: string
  item_number: string
  description: string
  purchase_date: string
  source_type: Opportunity['sourceType']
  warehouse: string | null
  quantity: number
  paid_unit_cents: number
  price_now_cents: number
  price_source: Opportunity['priceSource']
  purchase_limit: number | null
  qualifying_quantity: number
  savings_cents: number
  deadline: string
  status: OpportunityStatus
  created_at: string
  updated_at: string
  resolved_at: string | null
}

const toOpportunity = (r: Row): Opportunity => ({
  lineId: r.line_id,
  itemNumber: r.item_number,
  description: r.description,
  purchaseDate: r.purchase_date,
  sourceType: r.source_type,
  warehouse: r.warehouse,
  quantity: r.quantity,
  paidUnitCents: r.paid_unit_cents,
  priceNowCents: r.price_now_cents,
  priceSource: r.price_source,
  purchaseLimit: r.purchase_limit,
  qualifyingQuantity: r.qualifying_quantity,
  savingsCents: r.savings_cents,
  deadline: r.deadline,
  status: r.status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  resolvedAt: r.resolved_at,
})

const missing = (error: unknown) => error instanceof Error && /no such table:?\s*price_adjustment_opportunities/i.test(error.message)
const notConfigured = () =>
  new ApiError(503, 'adjustments_not_configured', 'Price-adjustment tracking is not set up on this cloud yet: apply the D1 migrations (0003), then try again.')

async function guarded<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (missing(error)) throw notConfigured()
    throw error
  }
}

/** All tracked opportunities, newest purchase first. An empty list before the migration is applied. */
export async function listOpportunities(db: SqlDatabase): Promise<Opportunity[]> {
  try {
    const rows = await db.all<Row>('SELECT * FROM price_adjustment_opportunities ORDER BY purchase_date DESC, line_id')
    return rows.map(toOpportunity)
  } catch (error) {
    if (missing(error)) return []
    throw error
  }
}

/** The owner's date must be within a day of the server's (time zones), so the 30-day window cannot be moved. */
export function assertPlausibleToday(today: string, now: Date): void {
  const t = Date.parse(`${today}T00:00:00Z`)
  if (!Number.isFinite(t) || Math.abs(t - Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`)) > 86_400_000) {
    throw new ApiError(400, 'invalid_request', 'today must be the current date.')
  }
}

export async function trackOpportunities(db: SqlDatabase, req: TrackOpportunityRequest, now: Date): Promise<Opportunity[]> {
  assertPlausibleToday(req.today, now)
  return guarded(async () => {
    const lines = await db.all<{ id: string; item_number: string; description: string; quantity: number; unit_price_cents: number | null; purchase_date: string | null; source_type: AdjustmentLine['sourceType']; warehouse: string | null }>(
      `SELECT i.id, i.item_number, i.description, i.quantity, i.unit_price_cents, r.purchase_date, r.source_type, r.warehouse
       FROM items i JOIN receipts r ON r.id = i.receipt_id
       WHERE i.item_number = ? OR ltrim(i.item_number, '0') = ltrim(?, '0')`,
      [req.itemNumber, req.itemNumber],
    )
    const checks = checkPriceAdjustment(
      { itemNumber: req.itemNumber, priceNowCents: req.priceNowCents, limit: req.limit },
      lines.map((l) => ({
        lineId: l.id,
        itemNumber: l.item_number,
        description: l.description,
        date: l.purchase_date ? l.purchase_date.slice(0, 10) : null,
        sourceType: l.source_type,
        warehouse: l.warehouse,
        quantity: l.quantity,
        unitPriceCents: l.unit_price_cents,
      })),
      req.today,
    ).filter((c) => c.qualifies)
    const at = now.toISOString()
    if (checks.length > 0) {
      await db.batch(
        checks.map((c) => ({
          sql: `INSERT INTO price_adjustment_opportunities (line_id, item_number, description, purchase_date, source_type, warehouse, quantity, paid_unit_cents,
                  price_now_cents, price_source, purchase_limit, qualifying_quantity, savings_cents, deadline, status, created_at, updated_at, resolved_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, NULL)
                ON CONFLICT (line_id) DO UPDATE SET price_now_cents = excluded.price_now_cents, price_source = excluded.price_source,
                  purchase_limit = excluded.purchase_limit, qualifying_quantity = excluded.qualifying_quantity, savings_cents = excluded.savings_cents,
                  updated_at = excluded.updated_at
                WHERE price_adjustment_opportunities.status = 'open' AND excluded.savings_cents > price_adjustment_opportunities.savings_cents`,
          params: [
            c.line.lineId,
            c.line.itemNumber,
            c.line.description,
            c.line.date!,
            c.line.sourceType,
            c.line.warehouse,
            c.line.quantity,
            c.line.unitPriceCents!,
            c.priceNowCents,
            req.source,
            req.limit,
            c.qualifyingQuantity,
            c.savingsCents,
            c.deadline!,
            at,
            at,
          ],
        })),
      )
    }
    if (checks.length === 0) return []
    const rows = await db.all<Row>(`SELECT * FROM price_adjustment_opportunities WHERE line_id IN (${checks.map(() => '?').join(', ')}) ORDER BY purchase_date DESC, line_id`, checks.map((c) => c.line.lineId))
    return rows.map(toOpportunity)
  })
}

export async function updateOpportunity(db: SqlDatabase, lineId: string, status: OpportunityStatus, now: Date): Promise<Opportunity> {
  return guarded(async () => {
    const at = now.toISOString()
    const { changes } = await db.run(
      'UPDATE price_adjustment_opportunities SET status = ?, updated_at = ?, resolved_at = ? WHERE line_id = ?',
      [status, at, status === 'open' ? null : at, lineId],
    )
    if (changes === 0) throw new ApiError(404, 'opportunity_not_found', 'That price-adjustment opportunity is not tracked.')
    const row = await db.first<Row>('SELECT * FROM price_adjustment_opportunities WHERE line_id = ?', [lineId])
    return toOpportunity(row!)
  })
}
