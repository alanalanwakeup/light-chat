import { describe, expect, it } from 'vitest'
import { checkFile, initialCrop, moveCrop, supportedImage } from './crop'

describe('头像选图和裁剪', () => {
  const size = { width: 600, height: 400 }
  const crop = initialCrop(size)

  it('支持旧版五种扩展名，保留 10 MiB 边界，不能选择空文件', () => {
    for (const name of ['a.png', 'a.JPG', 'a.JPEG', 'a.BMP', 'a.webp']) {
      expect(checkFile({ name, size: 10 * 1024 * 1024 })).toBe('')
      expect(checkFile({ name, size: 10 * 1024 * 1024 + 1 })).toMatch(/10 MiB/)
      expect(checkFile({ name, size: 0 })).toMatch(/读取/)
    }
    expect(checkFile({ name: 'a.png.svg', size: 20 })).toMatch(/PNG/)
  })

  it('按签名过滤重命名的文件', () => {
    const valid = (header: string) => supportedImage(Uint8Array.from(header, c => c.charCodeAt(0)))
    for (const data of ['\x89PNG\r\n\x1a\n', '\xff\xd8\xff', 'BM', 'RIFF0000WEBP']) expect(valid(data)).toBe(true)
    for (const data of ['GIF89a', '<svg>', 'RIFF0000WAVE', 'PNG']) expect(valid(data)).toBe(false)
  })

  it('以短边的四分之三居中，移动不能越界，单像素也可选', () => {
    expect(crop).toEqual({ x: 150, y: 50, edge: 300 })
    expect(initialCrop({ width: 400, height: 600 })).toEqual({ x: 50, y: 150, edge: 300 })
    expect(initialCrop({ width: 1, height: 1 })).toEqual({ x: 0, y: 0, edge: 1 })
    expect(moveCrop(size, crop, -999, 999)).toEqual({ x: 0, y: 100, edge: 300 })
    expect(moveCrop(size, crop, 999, -999)).toEqual({ x: 300, y: 0, edge: 300 })
  })

  it('固定对角点，四个角均可缩放，不能翻转或超过原图', () => {
    expect(moveCrop(size, crop, 50, 10, 'nw')).toEqual({ x: 200, y: 100, edge: 250 })
    expect(moveCrop(size, crop, 20, -50, 'ne')).toEqual({ x: 150, y: 0, edge: 350 })
    expect(moveCrop(size, crop, -80, 0, 'sw')).toEqual({ x: 100, y: 50, edge: 350 })
    expect(moveCrop(size, crop, 0, -999, 'se')).toEqual({ x: 150, y: 50, edge: 34 })
  })
})
