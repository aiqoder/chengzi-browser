import type { ImageAttachment } from '../../../shared/types'

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const
export const MAX_IMAGES = 4
const MAX_EDGE = 1568
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_ATTACHMENT_BYTES = 1_500_000

/**
 * 把用户选择的图片压成适合发给模型的附件。
 *
 * - 长边缩到 1568px：多数视觉模型的有效分辨率上限，再大只是白花 token。
 * - 统一转 WebP（不支持时退回 JPEG）：体积远小于原图，会话里也能长久保存。
 *   动图只会保留第一帧，视觉模型本来也只能看到一帧。
 */
export async function toAttachment(file: File): Promise<ImageAttachment> {
  if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) {
    throw new Error('仅支持 PNG、JPEG、WebP 或 GIF 图片')
  }
  if (file.size > MAX_FILE_BYTES) throw new Error('图片超过 20MB，请先压缩')
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error('无法读取这张图片，请换一张')
  }
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height))
    let width = Math.max(1, Math.round(bitmap.width * scale))
    let height = Math.max(1, Math.round(bitmap.height * scale))
    let quality = 0.85
    let blob: Blob
    // 会话会把图片按 base64 存进会话文件（上限 16MB），所以单张也压在 1.5MB 内。
    for (;;) {
      blob = await encode(bitmap, width, height, quality)
      if (blob.size <= MAX_ATTACHMENT_BYTES) break
      if (quality > 0.7) quality = 0.7
      else if (width > 1024 || height > 1024) {
        width = Math.max(1, Math.round(width / 1.5))
        height = Math.max(1, Math.round(height / 1.5))
      } else if (quality > 0.55) quality = 0.55
      else throw new Error('图片压缩后仍然过大，请换一张')
    }
    const mimeType = (blob.type === 'image/webp' ? 'image/webp' : 'image/jpeg') as ImageAttachment['mimeType']
    return { mimeType, data: await base64(blob) }
  } finally {
    bitmap.close()
  }
}

async function encode(bitmap: ImageBitmap, width: number, height: number, quality: number) {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法处理这张图片')
  context.drawImage(bitmap, 0, 0, width, height)
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality })
  return blob.type === 'image/webp' ? blob : canvas.convertToBlob({ type: 'image/jpeg', quality })
}

/**
 * 生成会话里留存的缩略图。
 *
 * 会话文件有 16MB 上限，原图全部落盘很快会把历史撑爆；
 * 回显只需要小图，重试时也能继续发给模型。
 */
export async function toThumbnail(image: ImageAttachment, edge = 800): Promise<ImageAttachment> {
  try {
    const binary = atob(image.data)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
    const bitmap = await createImageBitmap(new Blob([bytes], { type: image.mimeType }))
    try {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height))
      const width = Math.max(1, Math.round(bitmap.width * scale))
      const height = Math.max(1, Math.round(bitmap.height * scale))
      const canvas = new OffscreenCanvas(width, height)
      const context = canvas.getContext('2d')
      if (!context) return image
      context.drawImage(bitmap, 0, 0, width, height)
      const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.8 })
      if (blob.type !== 'image/webp') return image
      return { mimeType: 'image/webp', data: await base64(blob) }
    } finally {
      bitmap.close()
    }
  } catch { return image }
}

function base64(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const value = String(reader.result)
      resolve(value.slice(value.indexOf(',') + 1))
    }
    reader.onerror = () => reject(new Error('无法读取这张图片'))
    reader.readAsDataURL(blob)
  })
}

export const imageURL = (image: ImageAttachment) => `data:${image.mimeType};base64,${image.data}`
