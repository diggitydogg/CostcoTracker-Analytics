/**
 * Coupon-book deals API (owner-only, cloud mode). See CLAUDE.md, Exception 2:
 * - the server fetches the public feed and the page images, owner-triggered,
 *   with an honest User-Agent and nothing else, and never fetches a page twice;
 * - the browser reads (OCR) each page; the image is not stored;
 * - only deal facts are saved: item number, product text, amount off or sale
 *   price, dates, limit, and the source page.
 */
import { z } from 'zod'
import { ITEM_NUMBER_PATTERN } from '../categories/suggestProtocol'
import { isCouponImageUrl } from './couponFeed'

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const cents = z.number().int().min(1).max(10_000_000)
const postUrl = z
  .string()
  .max(300)
  .regex(/^https:\/\/www\.costcoinsider\.com\/[a-z0-9-]+\/?$/)
const pageUrl = z.string().max(300).refine(isCouponImageUrl, { error: 'pageUrl must be a coupon-book page image on costcoinsider.com.' })

export const couponPageSchema = z.object({ url: pageUrl, read: z.boolean() })
export const couponBookSchema = z.object({
  postUrl,
  title: z.string().max(120),
  kind: z.enum(['book', 'weekly']),
  validFrom: day,
  validTo: day,
  pages: z.array(couponPageSchema),
})
export type CouponBookStatus = z.infer<typeof couponBookSchema>
export const couponBooksResponseSchema = z.object({ books: z.array(couponBookSchema) })

/** One coupon read on a page; amounts that could not be read are null. */
export const pageOfferSchema = z
  .object({
    itemNumbers: z.array(z.string().regex(ITEM_NUMBER_PATTERN)).min(1).max(12),
    productText: z.string().max(120),
    amountOffCents: cents.nullable(),
    yourCostCents: cents.nullable(),
    limit: z.number().int().min(1).max(999).nullable(),
  })
  .strict()

/** The deal facts read from one page, saved once; the page is then never fetched again. Its dates and source come from the feed. */
export const savePageRequestSchema = z
  .object({
    pageUrl,
    offers: z.array(pageOfferSchema).max(80),
  })
  .strict()
export type SavePageRequest = z.infer<typeof savePageRequestSchema>

/** A saved deal: one item number on one coupon. */
export const dealSchema = z.object({
  pageUrl,
  postUrl,
  title: z.string(),
  itemNumber: z.string(),
  productText: z.string(),
  amountOffCents: cents.nullable(),
  yourCostCents: cents.nullable(),
  limit: z.number().int().nullable(),
  validFrom: day,
  validTo: day,
})
export type Deal = z.infer<typeof dealSchema>
export const dealsResponseSchema = z.object({ deals: z.array(dealSchema) })
