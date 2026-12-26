import type { OcrLine } from '../../analytics/deals/couponPage'
import type { CouponPageReader } from '../dashboard/context'
import { readWordsOnDevice, releaseOnDeviceReader } from '../photo/onDevice'

/**
 * Reads a coupon-book page image on this device. The page is enlarged 2x and
 * only its green channel is kept: the small print on red and blue coupons
 * reads much better that way (the approach costco-adjust uses with Tesseract).
 * The image stays in memory only while it is read.
 */
async function toCanvas(image: Blob): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(image)
  try {
    const scale = Math.min(2, 2400 / Math.max(bitmap.width, 1))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw new Error('This browser cannot prepare images for reading.')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const px = ctx.getImageData(0, 0, canvas.width, canvas.height)
    const d = px.data
    for (let i = 0; i < d.length; i += 4) d[i] = d[i + 2] = d[i + 1]!
    ctx.putImageData(px, 0, 0)
    return canvas
  } finally {
    bitmap.close()
  }
}

export const browserCouponPageReader: CouponPageReader = {
  read: async (image, onProgress): Promise<OcrLine[]> => {
    const canvas = await toCanvas(image)
    try {
      return await readWordsOnDevice(canvas, onProgress)
    } finally {
      canvas.width = canvas.height = 0
    }
  },
  release: releaseOnDeviceReader,
}
