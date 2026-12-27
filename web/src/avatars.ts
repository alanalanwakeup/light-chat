import type { Account } from './client'

const prefix = 'media://avatar/'

export function uploadedAvatar(value: unknown): value is string {
  return typeof value === 'string' && /^media:\/\/avatar\/avatar_[0-9a-f]{32}$/.test(value)
}

export function downloadableAvatar(value: unknown): value is string {
  return uploadedAvatar(value) ||
    (typeof value === 'string' && /^media:\/\/avatar\/avatar_\d{16}_[0-9a-f]{1,16}$/.test(value))
}

interface Entry {
  listeners: Set<() => void>
  request?: AbortController
  src?: string
}

// 一个会话共享一份正在下载或已解码的头像。浏览器可保留副本，下次登录仍需向服务端校验。
export class AvatarCache {
  private entries = new Map<string, Entry>()

  constructor(private uid: number, private ticket: () => string) {}

  current(url: string) {
    return this.entries.get(url)?.src
  }

  subscribe(url: string, listener: () => void) {
    if (!downloadableAvatar(url) || !this.ticket()) return () => {}
    let entry = this.entries.get(url)
    if (!entry) {
      entry = { listeners: new Set() }
      this.entries.set(url, entry)
    }
    const { listeners } = entry
    listeners.add(listener)
    if (!entry.request && !entry.src) void this.download(url, entry)
    return () => { listeners.delete(listener) }
  }

  private async download(url: string, entry: Entry) {
    const request = new AbortController()
    entry.request = request
    const timer = window.setTimeout(() => request.abort(), 15000)
    let src: string | undefined
    try {
      const response = await fetch('/media/get?file_id=' + url.slice(prefix.length), {
        headers: { Authorization: 'Bearer ' + this.ticket(), 'X-LightChat-Uid': String(this.uid) },
        signal: request.signal, redirect: 'error', mode: 'same-origin',
      })
      if (!response.ok || response.headers.get('Content-Type') !== 'image/png') return
      const png = await response.blob()
      if (!png.size || png.size > 2 * 1024 * 1024 || request.signal.aborted) return
      src = URL.createObjectURL(png)
      const image = new Image()
      image.src = src
      await image.decode()
      if (request.signal.aborted || image.naturalWidth !== image.naturalHeight ||
          !image.naturalWidth || image.naturalWidth > 512) return
      entry.src = src
      for (const listener of entry.listeners) listener()
    } catch {
      // 本次保留默认图，重新打开资料或刷新关系时可以重试。
    } finally {
      window.clearTimeout(timer)
      if (src && !entry.src) URL.revokeObjectURL(src)
      entry.request = undefined
    }
  }

  retain(people: readonly Account[]) {
    const keep = new Set(people.filter(person => person.relation !== 'inactive' && !person.avatarPreview)
      .map(person => person.avatarUrl))
    for (const [url, entry] of this.entries) {
      if (keep.has(url)) continue
      this.entries.delete(url)
      entry.listeners.clear()
      entry.request?.abort()
      if (entry.src) URL.revokeObjectURL(entry.src)
    }
  }
}
