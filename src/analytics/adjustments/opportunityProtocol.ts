/**
 * Tracked price-adjustment opportunities: the shared protocol for
 * /api/adjustments/opportunities (owner-only). The server computes every
 * amount itself from the synced purchases (checkPriceAdjustment); the client
 * only says which item, what price it saw, and how.
 */
import { z } from 'zod'
import { ITEM_NUMBER_PATTERN } from '../categories/suggestProtocol'

export type OpportunityStatus = 'open' | 'claimed' | 'dismissed'

export type Opportunity = {
  lineId: string
  itemNumber: string
  description: string
  purchaseDate: string
  sourceType: 'warehouse' | 'online' | 'synthetic'
  warehouse: string | null
  quantity: number
  paidUnitCents: number
  priceNowCents: number
  priceSource: 'photo' | 'typed' | 'coupon'
  purchaseLimit: number | null
  qualifyingQuantity: number
  savingsCents: number
  deadline: string
  status: OpportunityStatus
  createdAt: string
  updatedAt: string
  resolvedAt: string | null
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

/** POST /api/adjustments/opportunities: track every qualifying purchase of this item at this price. */
export const trackOpportunityRequestSchema = z
  .object({
    itemNumber: z.string().regex(ITEM_NUMBER_PATTERN),
    priceNowCents: z.number().int().positive().max(10_000_000),
    limit: z.number().int().positive().max(999).nullable(),
    source: z.enum(['photo', 'typed', 'coupon']),
    /** The owner's local date; must be within a day of the server's. */
    today: isoDate,
  })
  .strict()
export type TrackOpportunityRequest = z.infer<typeof trackOpportunityRequestSchema>

/** PATCH /api/adjustments/opportunities/:lineId */
export const updateOpportunityRequestSchema = z.object({ status: z.enum(['open', 'claimed', 'dismissed']) }).strict()

export const opportunitySchema = z.object({
  lineId: z.string(),
  itemNumber: z.string(),
  description: z.string(),
  purchaseDate: isoDate,
  sourceType: z.enum(['warehouse', 'online', 'synthetic']),
  warehouse: z.string().nullable(),
  quantity: z.number(),
  paidUnitCents: z.number(),
  priceNowCents: z.number(),
  priceSource: z.enum(['photo', 'typed', 'coupon']),
  purchaseLimit: z.number().nullable(),
  qualifyingQuantity: z.number(),
  savingsCents: z.number(),
  deadline: isoDate,
  status: z.enum(['open', 'claimed', 'dismissed']),
  createdAt: z.string(),
  updatedAt: z.string(),
  resolvedAt: z.string().nullable(),
})
export const opportunitiesResponseSchema = z.object({ opportunities: z.array(opportunitySchema) })
export const trackResponseSchema = z.object({ tracked: z.array(opportunitySchema), opportunities: z.array(opportunitySchema) })

/** How an open opportunity stands on `today`: still open, or past its deadline. */
export const isExpired = (o: Opportunity, today: string) => o.status === 'open' && o.deadline < today
