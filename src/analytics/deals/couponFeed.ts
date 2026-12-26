/**
 * Reads Costco Insider's public RSS feed (costcoinsider.com/feed/) into
 * coupon books: the coupon-book and weekly-coupon posts, their validity dates
 * as the post states them, and the page images. Pure; the fetch happens
 * on the server, owner-triggered (see server/deals.ts and CLAUDE.md, Exception 2).
 *
 * Nothing is guessed: a post whose dates cannot be read is left out.
 */

export const COUPON_SITE = 'https://www.costcoinsider.com'
export const COUPON_FEED_URL = `${COUPON_SITE}/feed/`
/** Sent with every request to the site: honest and nothing else. */
export const COUPON_USER_AGENT = 'CostcoTrackerAnalytics/1.0 (personal coupon-book reader; owner-triggered)'
/** At most this many current/upcoming books are offered. */
export const MAX_BOOKS = 3
/** At most this many pages per book are read. */
export const MAX_PAGES_PER_BOOK = 30

export type CouponBook = {
  /** The post on costcoinsider.com (the source every deal links back to). */
  postUrl: string
  title: string
  kind: 'book' | 'weekly'
  validFrom: string
  validTo: string
  /** Full-size page images, in the order the post shows them. */
  pages: string[]
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

const decode = (s: string) =>
  s
    .replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' })[e]!)

const tag = (xml: string, name: string): string | null => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml)
  return m ? decode(m[1]!.trim()) : null
}

/**
 * Only images in the site's own uploads folder are coupon pages:
 * https://www.costcoinsider.com/wp-content/uploads/YYYY/MM/<name>.jpg
 */
export function isCouponImageUrl(url: string): boolean {
  return /^https:\/\/www\.costcoinsider\.com\/wp-content\/uploads\/\d{4}\/\d{2}\/[A-Za-z0-9._-]{1,160}\.(?:jpe?g|png|webp)$/.test(url) && !url.includes('..')
}

/** The largest image of each <img> (from srcset, else src), cover pages left out. */
export function pageImages(html: string): string[] {
  const out: string[] = []
  for (const img of html.match(/<img\b[^>]*>/gi) ?? []) {
    const srcset = /\ssrcset="([^"]+)"/i.exec(img)?.[1]
    let best = /\ssrc="([^"]+)"/i.exec(img)?.[1] ?? ''
    if (srcset) {
      let width = -1
      for (const part of decode(srcset).split(',')) {
        const [u, w] = part.trim().split(/\s+/)
        const n = Number(/^(\d+)w$/.exec(w ?? '')?.[1] ?? 0)
        if (u && n > width) {
          width = n
          best = u
        }
      }
    }
    best = decode(best)
    if (!isCouponImageUrl(best) || /-cover\b/i.test(best) || out.includes(best)) continue
    out.push(best)
  }
  return out
}

const iso = (y: number, m: number, d: number) => `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`

/** The year that puts month/day nearest the post date (a post in December may cover January). */
function nearestYear(month: number, day: number, posted: Date): number {
  const y = posted.getUTCFullYear()
  const candidates = [y - 1, y, y + 1]
  return candidates.reduce((best, c) => (Math.abs(Date.UTC(c, month, day) - posted.getTime()) < Math.abs(Date.UTC(best, month, day) - posted.getTime()) ? c : best), y)
}

/**
 * "coupons run from December 21st through January 18th", "valid from November 30th
 * through December 6th", "starts on October 30th and runs through November 30th".
 */
export function parseValidity(text: string, posted: Date): { validFrom: string; validTo: string } | null {
  const month = `(${MONTHS.join('|')})`
  const re = new RegExp(`${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?(?:\\s+\\d{4})?\\s+(?:and\\s+runs?\\s+)?(?:through|until|to|-|–)\\s+${month}\\s+(\\d{1,2})(?:st|nd|rd|th)?`, 'i')
  const m = re.exec(text)
  if (!m) return null
  const m1 = MONTHS.indexOf(m[1]!.toLowerCase())
  const d1 = Number(m[2])
  const m2 = MONTHS.indexOf(m[3]!.toLowerCase())
  const d2 = Number(m[4])
  if (d1 < 1 || d1 > 31 || d2 < 1 || d2 > 31) return null
  const y1 = nearestYear(m1, d1, posted)
  const y2 = m2 < m1 ? y1 + 1 : y1
  const validFrom = iso(y1, m1, d1)
  const validTo = iso(y2, m2, d2)
  const days = (Date.UTC(y2, m2, d2) - Date.UTC(y1, m1, d1)) / 86_400_000
  return days >= 0 && days <= 62 ? { validFrom, validTo } : null
}

/** Every coupon-book or weekly-coupon post in the feed whose dates and pages could be read. */
export function parseCouponFeed(xml: string): CouponBook[] {
  const books: CouponBook[] = []
  for (const item of xml.match(/<item\b[\s\S]*?<\/item>/g) ?? []) {
    const title = tag(item, 'title') ?? ''
    const link = tag(item, 'link') ?? ''
    const posted = new Date(tag(item, 'pubDate') ?? '')
    const content = tag(item, 'content:encoded') ?? ''
    const kind = /\bcoupon book\b/i.test(title) ? 'book' : /\bcoupons\b/i.test(title) ? 'weekly' : null
    if (!kind || Number.isNaN(posted.getTime())) continue
    if (!/^https:\/\/www\.costcoinsider\.com\/[a-z0-9-]+\/?$/.test(link)) continue
    const text = content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
    const validity = parseValidity(text, posted)
    const pages = pageImages(content).slice(0, MAX_PAGES_PER_BOOK)
    if (!validity || pages.length === 0) continue
    books.push({ postUrl: link, title: title.slice(0, 120), kind, ...validity, pages })
  }
  return books
}

/** Books that have not ended by `today` (current or upcoming), soonest first. */
export function currentBooks(books: readonly CouponBook[], today: string): CouponBook[] {
  return books
    .filter((b) => b.validTo >= today)
    .sort((a, b) => a.validFrom.localeCompare(b.validFrom) || a.postUrl.localeCompare(b.postUrl))
    .slice(0, MAX_BOOKS)
}
