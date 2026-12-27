export type Size = { width: number, height: number }
export type Crop = { x: number, y: number, edge: number }

export function checkFile(file: Pick<File, 'name' | 'size'>) {
  if (!/\.(png|jpe?g|bmp|webp)$/i.test(file.name)) return '请选择 PNG、JPG、JPEG、BMP 或 WebP 图片'
  if (!file.size) return '无法读取图片'
  if (file.size > 10 * 1024 * 1024) return '图片不能超过 10 MiB'
  return ''
}

export function supportedImage(header: Uint8Array) {
  const magic = String.fromCharCode(...header)
  return magic.startsWith('\x89PNG\r\n\x1a\n') || magic.startsWith('\xff\xd8\xff') ||
    magic.startsWith('BM') || (magic.startsWith('RIFF') && magic.slice(8) === 'WEBP')
}

export function initialCrop({ width, height }: Size): Crop {
  const edge = Math.max(1, Math.floor(Math.min(width, height) * 0.75))
  return { x: Math.floor((width - edge) / 2), y: Math.floor((height - edge) / 2), edge }
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Math.round(value)))
}

// 坐标始终基于原图。拖角时固定对角点，避免选框随屏幕缩放而越界。
export function moveCrop({ width, height }: Size, { x, y, edge }: Crop, dx: number, dy: number, corner = ''): Crop {
  if (!corner) return { x: clamp(x + dx, 0, width - edge), y: clamp(y + dy, 0, height - edge), edge }
  const left = corner.endsWith('w')
  const top = corner.startsWith('n')
  const limit = Math.min(left ? x + edge : width - x, top ? y + edge : height - y)
  const delta = Math.abs(dx) > Math.abs(dy) ? (left ? -dx : dx) : (top ? -dy : dy)
  const next = clamp(edge + delta, Math.min(limit, Math.ceil(Math.min(width, height) / 12)), limit)
  return { x: left ? x + edge - next : x, y: top ? y + edge - next : y, edge: next }
}

export function cropPng(image: ImageBitmap, { x, y, edge }: Crop) {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = Math.min(edge, 512)
  const context = canvas.getContext('2d')
  if (!context) throw new Error()
  // 与 Qt 的 OutputShape::RECT 一致，圆形仅用于提示，输出保留四角。
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, x, y, edge, edge, 0, 0, canvas.width, canvas.height)
  const png = canvas.toDataURL('image/png')
  if (!png.startsWith('data:image/png;base64,')) throw new Error()
  return png
}
