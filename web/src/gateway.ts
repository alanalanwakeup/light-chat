import type { Account, ChatClient, Conversation, Session } from './client'
import { TextChat } from './messages'
import { Channel, object, type Body } from './channel'

function rows(value: unknown): Body[] {
  // 旧协议在没有记录时省略数组。
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error()
  return value.map(object)
}

function positive(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error()
  return value
}

function profile(data: Body, useRemark = false): Account {
  const id = positive(data.uid)
  const handle = typeof data.lightchat_id === 'string' ? data.lightchat_id.trim() : ''
  const remark = useRemark && typeof data.remark === 'string' ? data.remark.trim() : ''
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  return { id, name: remark || name || handle || `用户 ${id}`, handle }
}

async function loadThreads(channel: Channel, uid: number, contacts: readonly Account[]) {
  const peers = new Map(contacts.map(person => [person.id, person]))
  const items: Conversation[] = []
  let cursor = 0
  while (true) {
    const page = await channel.request(1025, { uid, thread_id: cursor })
    if (page.error !== 0 || page.uid !== uid || typeof page.load_more !== 'boolean') throw new Error()
    const start = cursor
    for (const row of rows(page.threads)) {
      const id = positive(row.thread_id)
      const left = positive(row.user1_id)
      const right = positive(row.user2_id)
      if (id <= cursor || row.type !== 'private' || left === right ||
          (left !== uid && right !== uid)) throw new Error()
      const other = left === uid ? right : left
      const peer = peers.get(other) ?? { id: other, name: `用户 ${other}` }
      const latestId = row.latest_message_id === 0 ? 0 : positive(row.latest_message_id)
      const unread = row.unread_count === 0 || row.unread_count === undefined ? 0 : positive(row.unread_count)
      if (unread > latestId) throw new Error()
      items.push({ id, peer, messages: [], hasHistory: latestId > 0, latestId, unread })
      cursor = id
    }
    if (!page.load_more) return items
    if (cursor <= start || page.next_last_id !== cursor) throw new Error()
  }
}

const retryDelays = [1000, 2000, 4000, 8000, 16000]

function identity(login: Body, uid: number) {
  if (login.error !== 0 || login.uid !== uid) throw new Error()
  return {
    account: profile(login),
    contacts: rows(login.friend_list).map(friend => profile(friend, true)),
  }
}

// 会话在短暂断线期间继续存在。每次连接拥有独立的请求、心跳和关闭信号。
class OnlineSession implements Session {
  private lifetime = new AbortController()
  readonly closed = this.lifetime.signal
  private listeners = new Set<() => void>()
  private connected = true
  private attempt = 0
  private retryTimer?: number
  private loading?: Promise<readonly Conversation[]>
  readonly messaging: TextChat
  account: Account
  contacts: readonly Account[]

  readonly connection = {
    online: () => this.connected,
    subscribe: (listener: () => void) => {
      this.listeners.add(listener)
      return () => this.listeners.delete(listener)
    },
  }

  constructor(private channel: Channel, private url: URL, private uid: number,
              private ticket: string, login: Body) {
    if (channel.closed.aborted) throw new Error()
    const info = identity(login, uid)
    this.account = info.account
    this.contacts = info.contacts
    this.messaging = new TextChat(uid, body => this.channel.send(1017, body), this.closed,
      (id, body) => this.channel.request(id, body))
    this.watch(channel)
    this.start(channel)
  }

  private watch(channel: Channel) {
    channel.closed.addEventListener('abort', () => {
      if (this.closed.aborted || this.channel !== channel) return
      if (channel.permanent) return this.close()
      this.messaging.suspend()
      this.setConnected(false)
      this.schedule()
    }, { once: true })
  }

  private setConnected(value: boolean) {
    if (this.connected === value) return
    this.connected = value
    for (const listener of this.listeners) listener()
  }

  private start(channel: Channel) {
    channel.onText = (id, body) => this.messaging.receive(id, body)
    channel.startHeartbeat(this.uid)
  }

  private schedule() {
    if (this.closed.aborted) return
    if (this.attempt >= retryDelays.length) return this.close()
    this.retryTimer = window.setTimeout(() => void this.reconnect(), retryDelays[this.attempt++])
  }

  private async reconnect() {
    if (this.closed.aborted) return
    let channel: Channel
    try {
      channel = new Channel(new WebSocket(this.url))
    } catch {
      return this.schedule()
    }
    this.channel = channel
    this.watch(channel)
    try {
      const login = await channel.request(1005, { uid: this.uid, token: this.ticket })
      if (channel.closed.aborted) return
      if (login.error === 1002) return channel.close() // 节点暂时无法完成登录。
      const info = identity(login, this.uid)
      this.start(channel)
      const items = await loadThreads(channel, this.uid, info.contacts)
      if (channel.closed.aborted) return
      this.account = info.account
      this.contacts = info.contacts
      this.attempt = 0
      this.messaging.initialize(items)
      this.setConnected(true)
    } catch {
      // 传输中断由 watch 处理。仍在线时的鉴权拒绝或异常数据不能自动重试。
      if (!channel.closed.aborted) this.close()
    }
  }

  conversations() {
    if (this.messaging.current) return Promise.resolve(this.messaging.current)
    if (!this.connected || this.closed.aborted) return Promise.reject(new Error())
    const channel = this.channel
    // React 严格模式可能在上次加载完成前重新订阅。
    this.loading ??= loadThreads(channel, this.uid, this.contacts).then(items => {
      if (channel.closed.aborted) throw new Error()
      return this.messaging.initialize(items)
    }).finally(() => { this.loading = undefined })
    return this.loading
  }

  close() {
    if (this.closed.aborted) return
    window.clearTimeout(this.retryTimer)
    this.connected = false
    this.ticket = ''
    this.listeners.clear()
    this.lifetime.abort()
    this.channel.close()
  }
}

export const gateway: ChatClient = {
  async login({ email, password }, signal) {
    const http = new AbortController()
    const cancel = () => http.abort()
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel)
    const timer = window.setTimeout(cancel, 15000)
    let result: Body
    try {
      const response = await fetch('/user_login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, passwd: password }),
        redirect: 'error',
        signal: http.signal,
      })
      if (!response.ok) throw new Error()
      result = object(await response.json())
    } finally {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
    }

    signal.throwIfAborted()
    const { token, ws_path: path } = result
    if (result.error !== 0 || typeof token !== 'string' || !token ||
        typeof path !== 'string' || !/^\/ws\/[A-Za-z0-9_-]+$/.test(path)) throw new Error()
    const uid = positive(result.uid)
    const url = new URL(path, window.location.origin)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const channel = new Channel(new WebSocket(url))
    const close = () => channel.close()
    signal.addEventListener('abort', close)
    try {
      const login = await channel.request(1005, { uid, token })
      return new OnlineSession(channel, url, uid, token, login)
    } catch (error) {
      channel.close()
      throw error
    } finally {
      signal.removeEventListener('abort', close)
    }
  },
}
