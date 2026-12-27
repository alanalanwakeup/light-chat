import type { Account, ChatClient, Conversation, Session } from './client'

type Body = Record<string, unknown>

function object(value: unknown): Body {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
  return value as Body
}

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

type Pending = {
  reply: number
  resolve: (body: Body) => void
  reject: () => void
}

// 旧协议没有请求序号。登录和会话分页串行进行，超时后关闭整条连接，避免迟到的响应串入新请求。
class Channel {
  private readonly lifetime = new AbortController()
  private pending?: Pending
  readonly closed = this.lifetime.signal

  constructor(private socket: WebSocket) {
    socket.onclose = socket.onerror = () => this.close()
    socket.onmessage = event => {
      try {
        const { id, body } = object(JSON.parse(event.data))
        if (id === 1019) return // 主动消息不属于当前请求的应答。
        if (id === 1021 || !this.pending || id !== this.pending.reply) return this.close()
        this.pending.resolve(object(body))
      } catch {
        this.close()
      }
    }
  }

  close() {
    if (this.closed.aborted) return
    this.lifetime.abort()
    this.pending?.reject()
    const socket = this.socket
    socket.onopen = socket.onerror = socket.onclose = socket.onmessage = null
    socket.close()
  }

  request(id: number, body: Body): Promise<Body> {
    return new Promise((resolve, reject) => {
      if (this.closed.aborted || this.pending) return reject(new Error())
      const timer = window.setTimeout(() => this.close(), 15000)
      const finish = () => {
        window.clearTimeout(timer)
        this.pending = undefined
      }
      this.pending = {
        reply: id + 1,
        resolve: data => { finish(); resolve(data) },
        reject: () => { finish(); reject(new Error()) },
      }
      const send = () => {
        this.socket.onopen = null
        try {
          this.socket.send(JSON.stringify({ id, body }))
        } catch {
          this.close()
        }
      }
      if (this.socket.readyState === WebSocket.CONNECTING) this.socket.onopen = send
      else send()
    })
  }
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
      items.push({ id, peer, messages: [], hasHistory: Number(row.latest_message_id) > 0 })
      cursor = id
    }
    if (!page.load_more) return items
    if (cursor <= start || page.next_last_id !== cursor) throw new Error()
  }
}

function createSession(channel: Channel, uid: number, login: Body): Session {
  if (login.error !== 0 || login.uid !== uid || channel.closed.aborted) throw new Error()
  const account = profile(login)
  const contacts = rows(login.friend_list).map(friend => profile(friend, true))
  let loading: Promise<Conversation[]> | undefined
  return {
    account,
    contacts,
    closed: channel.closed,
    close: () => channel.close(),
    conversations() {
      // React 严格模式可能在上次加载完成前重新订阅。
      loading ??= loadThreads(channel, uid, contacts).finally(() => { loading = undefined })
      return loading
    },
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
      return createSession(channel, uid, login)
    } catch (error) {
      channel.close()
      throw error
    } finally {
      signal.removeEventListener('abort', close)
    }
  },
}
