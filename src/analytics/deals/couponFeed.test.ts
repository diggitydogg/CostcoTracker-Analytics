import { describe, expect, it } from 'vitest'
import { currentBooks, isCouponImageUrl, pageImages, parseCouponFeed, parseValidity } from './couponFeed'

const U = 'https://www.costcoinsider.com/wp-content/uploads'
const img = (name: string, extra = '') =>
  `<img width="635" height="953" src="${U}/2026/12/${name}-635x953.jpg" srcset="${U}/2026/12/${name}-635x953.jpg 635w, ${U}/2026/12/${name}.jpg 800w, ${U}/2026/12/${name}-200x300.jpg 200w" ${extra}/>`

const item = (title: string, link: string, pubDate: string, body: string) => `<item>
  <title>${title}</title>
  <link>${link}</link>
  <pubDate>${pubDate}</pubDate>
  <content:encoded><![CDATA[${body}]]></content:encoded>
</item>`

/** A synthetic feed shaped like the site's RSS (titles, dates and file names are made up). */
const feed = `<?xml version="1.0"?><rss><channel>
${item(
  'Example January 2027 Coupon Book',
  'https://www.costcoinsider.com/example-january-2027-coupon-book/',
  'Wed, 16 Dec 2026 12:00:00 +0000',
  `<p>This months coupons run from December 21st through January 18th.</p>${img('Book-Cover')}${img('Book-Page-1')}${img('Book-Page-2')}${img('Book-Page-1')}<img src="https://ads.example.com/banner.jpg"/>`,
)}
${item(
  'Example December 7th 2026 Coupons',
  'https://www.costcoinsider.com/example-december-7th-2026-coupons/',
  'Mon, 07 Dec 2026 12:00:00 +0000',
  `<p>This weeks coupons are valid from December 7th through December 13th.</p>${img('Weekly-Page-1')}`,
)}
${item('Example Food Court Review', 'https://www.costcoinsider.com/example-review/', 'Mon, 07 Dec 2026 12:00:00 +0000', `<p>Runs from May 1st through May 2nd.</p>${img('Review-1')}`)}
${item('Example Coupons Without Dates', 'https://www.costcoinsider.com/example-undated/', 'Mon, 07 Dec 2026 12:00:00 +0000', `<p>Great deals this week.</p>${img('Undated-1')}`)}
${item('Example February 2027 Coupon Book', 'https://evil.example.com/x/', 'Mon, 07 Dec 2026 12:00:00 +0000', `<p>run from January 19th through February 15th.</p>${img('Other-1')}`)}
</channel></rss>`

describe('parseCouponFeed', () => {
  const books = parseCouponFeed(feed)

  it('reads coupon-book and weekly posts with their dates and full-size pages, in order, without the cover', () => {
    expect(books).toEqual([
      {
        postUrl: 'https://www.costcoinsider.com/example-january-2027-coupon-book/',
        title: 'Example January 2027 Coupon Book',
        kind: 'book',
        validFrom: '2026-12-21',
        validTo: '2027-01-18',
        pages: [`${U}/2026/12/Book-Page-1.jpg`, `${U}/2026/12/Book-Page-2.jpg`],
      },
      {
        postUrl: 'https://www.costcoinsider.com/example-december-7th-2026-coupons/',
        title: 'Example December 7th 2026 Coupons',
        kind: 'weekly',
        validFrom: '2026-12-07',
        validTo: '2026-12-13',
        pages: [`${U}/2026/12/Weekly-Page-1.jpg`],
      },
    ])
  })

  it('leaves out other posts, posts without readable dates, and links off the site', () => {
    expect(books.map((b) => b.title)).not.toContain('Example Food Court Review')
    expect(books.map((b) => b.title)).not.toContain('Example Coupons Without Dates')
    expect(books.map((b) => b.title)).not.toContain('Example February 2027 Coupon Book')
  })

  it('offers only books that have not ended, soonest first', () => {
    expect(currentBooks(books, '2026-12-10').map((b) => b.kind)).toEqual(['weekly', 'book'])
    expect(currentBooks(books, '2026-12-26').map((b) => b.kind)).toEqual(['book'])
    expect(currentBooks(books, '2027-01-19')).toEqual([])
  })

  it('returns nothing for something that is not a feed', () => {
    expect(parseCouponFeed('<html>not a feed</html>')).toEqual([])
  })
})

describe('parseValidity', () => {
  const posted = new Date('2026-12-16T12:00:00Z')
  it('reads the phrasings the site uses, with the year from the post date', () => {
    expect(parseValidity('coupons run from December 21st through January 18th.', posted)).toEqual({ validFrom: '2026-12-21', validTo: '2027-01-18' })
    expect(parseValidity('This ad starts on October 30th and runs through November 30th.', new Date('2026-10-23T00:00:00Z'))).toEqual({
      validFrom: '2026-10-30',
      validTo: '2026-11-30',
    })
    // Posted in December about a book starting in January.
    expect(parseValidity('valid from January 19th through February 15th', posted)).toEqual({ validFrom: '2027-01-19', validTo: '2027-02-15' })
  })
  it('rejects missing or implausible ranges', () => {
    expect(parseValidity('Great deals this week', posted)).toBeNull()
    expect(parseValidity('from January 1st through June 30th', posted)).toBeNull()
  })
})

describe('isCouponImageUrl and pageImages', () => {
  it('accepts only images in the site uploads folder', () => {
    expect(isCouponImageUrl(`${U}/2026/12/Book-Page-1.jpg`)).toBe(true)
    expect(isCouponImageUrl('http://www.costcoinsider.com/wp-content/uploads/2026/12/a.jpg')).toBe(false)
    expect(isCouponImageUrl('https://www.costcoinsider.com.evil.example/wp-content/uploads/2026/12/a.jpg')).toBe(false)
    expect(isCouponImageUrl(`${U}/2026/12/../../wp-admin/a.jpg`)).toBe(false)
    expect(isCouponImageUrl(`${U}/2026/12/a.jpg?x=1`)).toBe(false)
    expect(isCouponImageUrl(`${U}/2026/12/a.svg`)).toBe(false)
  })
  it('picks the widest image of a srcset, else src', () => {
    expect(pageImages(img('P-1'))).toEqual([`${U}/2026/12/P-1.jpg`])
    expect(pageImages(`<img src="${U}/2026/11/Only.png">`)).toEqual([`${U}/2026/11/Only.png`])
  })
})
