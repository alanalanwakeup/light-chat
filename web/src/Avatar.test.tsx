import { act, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Avatar, Avatars } from './Avatar'
import { AvatarCache } from './avatars'
import type { Account } from './client'
import first from './qt/head_1.jpg'
import second from './qt/head_2.jpg'

const a = 'media://avatar/avatar_1700000000000000_abcd'
const b = 'media://avatar/avatar_' + 'b'.repeat(32)
const friend: Account = { id: 8, name: '甲', avatarUrl: a, relation: 'active' }
const fetchImage = vi.fn()
const decode = vi.fn()
const revoke = vi.fn()
const create = vi.fn()
const picture = { ok: true, headers: new Headers({ 'Content-Type': 'image/png' }),
  blob: async () => new Blob(['PNG']) }

function views(cache: AvatarCache, person: Account) {
  return <Avatars.Provider value={cache}>
    <Avatar person={person} />
    <Avatar person={person} />
  </Avatars.Provider>
}

function sources(container: HTMLElement) {
  return Array.from(container.querySelectorAll('img'), img => img.getAttribute('src'))
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fetchImage.mockReset().mockResolvedValue(picture))
  vi.stubGlobal('URL', { createObjectURL: create.mockReset().mockReturnValue('blob:first'),
    revokeObjectURL: revoke.mockReset() })
  decode.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('Image', class {
    naturalWidth = 300
    naturalHeight = 300
    decode = decode
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('头像下载和展示', () => {
  it('内置图、裁剪结果、无效地址及关系失效不下载，缺图使用第一张', () => {
    const cache = new AvatarCache(7, () => 'sample')
    const view = render(views(cache, { ...friend, avatarUrl: undefined, portrait: 1 }))
    expect(sources(view.container)).toEqual([second, second])
    view.rerender(views(cache, { ...friend, avatarPreview: 'data:preview' }))
    expect(sources(view.container)).toEqual(['data:preview', 'data:preview'])
    for (const person of [{ ...friend, relation: 'inactive' as const },
      ...[undefined, '', 'https://example.invalid', a + '&uid=7', b + '/', 'media://file/123'].map(
        avatarUrl => ({ ...friend, avatarUrl }))]) {
      view.rerender(views(cache, person))
      expect(sources(view.container)).toEqual([first, first])
    }
    expect(fetchImage).not.toHaveBeenCalled()
  })

  it('旧版编号只请求一次，挂载时直接复用缓存，移除好友时释放', async () => {
    const cache = new AvatarCache(7, () => 'sample')
    const view = render(views(cache, friend))
    expect(sources(view.container)).toEqual([first, first])
    expect(fetchImage).toHaveBeenCalledWith('/media/get?file_id=avatar_1700000000000000_abcd', {
      headers: { Authorization: 'Bearer sample', 'X-LightChat-Uid': '7' },
      signal: expect.any(AbortSignal), mode: 'same-origin', redirect: 'error',
    })
    await act(async () => {})
    expect(sources(view.container)).toEqual(['blob:first', 'blob:first'])
    view.unmount()
    const again = render(views(cache, friend))
    expect(sources(again.container)).toEqual(['blob:first', 'blob:first'])
    expect(fetchImage).toHaveBeenCalledOnce()
    cache.retain([{ ...friend, relation: 'inactive' }])
    expect(revoke).toHaveBeenCalledWith('blob:first')
    expect(cache.current(a)).toBeUndefined()
  })

  it('换图期间旧图解码晚到，不能覆盖新图或泄漏旧地址', async () => {
    const cache = new AvatarCache(7, () => 'sample')
    let release!: () => void
    decode.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
    const view = render(views(cache, friend))
    await act(async () => {})
    const updated = { ...friend, avatarUrl: b }
    create.mockReturnValue('blob:new')
    cache.retain([updated])
    view.rerender(views(cache, updated))
    await act(async () => {})
    expect(sources(view.container)).toEqual(['blob:new', 'blob:new'])
    await act(async () => release())
    expect(sources(view.container)).toEqual(['blob:new', 'blob:new'])
    expect(revoke).toHaveBeenCalledWith('blob:first')
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['断网', '404', '类型不符', '空文件', '过大', '解码失败'])('%s 保留默认图，再次打开可重试', async reason => {
    const cache = new AvatarCache(7, () => 'sample')
    if (reason === '断网') fetchImage.mockRejectedValueOnce(new Error())
    if (reason === '404') fetchImage.mockResolvedValueOnce({ ok: false })
    if (reason === '类型不符') fetchImage.mockResolvedValueOnce({ ...picture, headers: new Headers() })
    if (reason === '空文件' || reason === '过大') fetchImage.mockResolvedValueOnce({
      ...picture, blob: async () => ({ size: reason === '空文件' ? 0 : 2097153 }),
    })
    if (reason === '解码失败') decode.mockRejectedValueOnce(new Error())
    const view = render(views(cache, friend))
    await act(async () => {})
    expect(sources(view.container)).toEqual([first, first])
    if (reason === '解码失败') expect(revoke).toHaveBeenCalledOnce()
    view.unmount()
    const again = render(views(cache, friend))
    await act(async () => {})
    expect(fetchImage).toHaveBeenCalledTimes(2)
    expect(sources(again.container)).toEqual(['blob:first', 'blob:first'])
  })

  it('下载超时或退出会话会取消请求，迟到正文不再解码', async () => {
    for (const timedOut of [true, false]) {
      const cache = new AvatarCache(7, () => 'sample')
      let finish!: (value: typeof picture) => void
      fetchImage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      const view = render(views(cache, friend))
      const signal = fetchImage.mock.calls.at(-1)![1].signal
      if (timedOut) vi.advanceTimersByTime(15000)
      else cache.retain([])
      expect(signal.aborted).toBe(true)
      await act(async () => finish(picture))
      expect(create).not.toHaveBeenCalled()
      expect(sources(view.container)).toEqual([first, first])
      view.unmount()
    }
  })
})
