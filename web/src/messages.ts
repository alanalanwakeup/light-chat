import { fileContent, validFile, type FileInfo } from './attachments'
import { historyPage, liveEntry, type Body, type Entry } from './history'
import type { Account, Conversation, Message, Messaging } from './client'

// ChatServer 的 JSON 应答可能把每个 UTF-16 码元写成 6 字节的转义序列。
// 在 32000 字节的 TCP 正文内给字段和格式化留出空间。
const textLimit = 5000

export function textProblem(text: string) {
  if (text.length > textLimit) return '消息太长，请分开发送'
  if (/[\0\uD800-\uDFFF]/u.test(text)) return '消息中包含无效字符'
  return ''
}

export function canMessage(peer: Account) {
  return peer.relation === undefined || peer.relation === 'active'
}

type Listener = (items: readonly Conversation[]) => void
type Query = (id: 1029 | 1039, body: Body) => Promise<Body>

export class TextChat implements Messaging {
  onUnknown?: (threadId: number, sender: number, push: Body) => void
  onInactive?: (friendId: number) => void
  private listeners = new Set<Listener>()
  private timers = new Map<string, number>()
  private early: Body[] = []
  // cursor 来自最后一页历史，covered 内的未读数已由会话快照或已读确认结算。
  private positions = new Map<number, { cursor: number, covered: number }>()
  private prefetch = new Set<number>()
  private active?: number
  private seen = 0
  private needsPage = false
  private running = false
  private online = true
  private threads?: readonly Conversation[]

  constructor(
    private uid: number,
    private write: (body: Body) => void,
    private closed: AbortSignal,
    private query?: Query,
  ) {
    closed.addEventListener('abort', () => {
      for (const timer of this.timers.values()) window.clearTimeout(timer)
      this.timers.clear()
      this.listeners.clear()
      this.early = []
      this.positions.clear()
      this.prefetch.clear()
      this.threads = undefined
    })
  }

  get current() {
    return this.threads
  }

  suspend() {
    this.online = false
    this.prefetch.clear()
    this.early = []
    this.seen = 0
    this.needsPage = false
    for (const timer of this.timers.values()) window.clearTimeout(timer)
    this.timers.clear()
    if (!this.threads) return
    this.threads = this.threads.map(thread => ({
      ...thread, sync: undefined,
      messages: thread.messages.map(message =>
        'state' in message && message.state === 'sending' ? { ...message, state: 'timeout' } : message),
    }))
    for (const listener of this.listeners) listener(this.threads)
  }

  initialize(items: readonly Conversation[]) {
    // 重连后以新列表的成员和未读数为准。复用已核实会话的消息及历史游标。
    const cached = new Map(this.threads?.map(thread => [thread.id, thread]))
    const previous = this.positions
    this.positions = new Map()
    this.online = true
    this.threads = items.map(item => {
      const old = cached.get(item.id)
      const same = old?.peer.id === item.peer.id && (old.latestId ?? 0) <= (item.latestId ?? 0)
      const cursor = same ? previous.get(item.id)?.cursor ?? 0 : 0
      this.positions.set(item.id, { cursor, covered: item.latestId ?? 0 })
      return same ? { ...item, messages: old.messages } : item
    })
    for (const body of this.early) this.receive(1019, body)
    this.early = []
    for (const listener of this.listeners) listener(this.threads)
    this.view(this.active)
    return this.threads
  }

  subscribe(listener: Listener) {
    this.listeners.add(listener)
    if (this.threads) listener(this.threads)
    return () => this.listeners.delete(listener)
  }

  private find(id: number) {
    return this.threads?.find(t => t.id === id)
  }

  // 只追加已由 1014、1015、1026 或 1028 核实的会话。保留其他会话的游标、待确认消息和当前选择。
  addThread(item: Conversation, covered = item.latestId ?? 0) {
    if (!this.threads || !this.online || this.closed.aborted) throw new Error()
    const existing = this.threads.find(t => t.id === item.id || t.peer.id === item.peer.id)
    if (existing) {
      if (existing.id !== item.id || existing.peer.id !== item.peer.id) throw new Error()
      return
    }
    this.positions.set(item.id, { cursor: 0, covered })
    this.threads = [...this.threads, item]
    for (const listener of this.listeners) listener(this.threads)
  }

  acceptThread(id: number, peer: Account, read: number, entries: Entry[]) {
    // 1014 和 1015 能先更新预览，但不能跳过两人过去的历史。已缓存的会话沿用原游标和未读快照。
    this.addThread({ id, peer, messages: [], hasHistory: true, unread: 0 }, read)
    this.prefetch.add(id)
    this.merge(this.find(id)!, entries, 'history', 'loading')
    void this.drain()
  }

  removePeer(peerId: number) {
    if (!this.threads) return
    const thread = this.threads.find(item => item.peer.id === peerId)
    if (thread) {
      for (const message of thread.messages) {
        if (typeof message.id !== 'string') continue
        window.clearTimeout(this.timers.get(message.id))
        this.timers.delete(message.id)
      }
      if (thread.id === this.active) this.view()
      this.positions.delete(thread.id)
      this.prefetch.delete(thread.id)
    }
    // 尚未建聊的联系人也要触发列表刷新。
    this.threads = this.threads.filter(item => item !== thread)
    for (const listener of this.listeners) listener(this.threads)
  }

  updatePeer(peer: Account) {
    if (!this.threads) return
    this.threads = this.threads.map(thread => {
      if (thread.peer.id !== peer.id) return thread
      if (peer.relation !== 'inactive') return { ...thread, peer }
      const messages = thread.messages.map((message): Message => {
        if (!('state' in message) || message.state !== 'sending') return message
        window.clearTimeout(this.timers.get(message.id))
        this.timers.delete(message.id)
        return { ...message, state: 'failed' }
      })
      return { ...thread, peer, messages }
    })
    // 资料页可能还没有会话，也需要刷新联系人。
    for (const listener of this.listeners) listener(this.threads)
  }

  private publish(thread: Conversation, changes: Partial<Conversation>) {
    if (!this.threads) return
    this.threads = this.threads.map(item => item === thread ? { ...item, ...changes } : item)
    for (const listener of this.listeners) listener(this.threads)
  }

  view(id?: number) {
    if (!this.query || this.closed.aborted) return
    this.active = id
    if (!this.online) return
    this.seen = 0
    this.needsPage = id !== undefined
    if (id === undefined) return
    const thread = this.find(id)
    if (!thread) return
    this.publish(thread, { sync: 'loading' })
    void this.drain()
  }

  markRead(id: number, through: number) {
    const thread = this.find(id)
    if (!this.online || id !== this.active || thread?.sync !== 'ready' || !thread.unread ||
        through !== thread.latestId || through <= this.seen) return
    // 新推送可能越过离线消息。先补齐增量，再越过这些消息提交已读。
    if (through > this.positions.get(id)!.cursor) {
      this.needsPage = true
      this.publish(thread, { sync: 'loading' })
    } else {
      this.seen = through
    }
    void this.drain()
  }

  // 1029 和 1039 共用一个没有请求序号的通道。切换会话后只缓存旧请求的结果。
  private async drain() {
    if (!this.query || this.running) return
    this.running = true
    try {
      while (this.online && !this.closed.aborted) {
        // 先处理用户当前打开的会话。审批后的后台分页只补历史，不切换会话或提交已读。
        const foreground = this.active !== undefined && (this.needsPage || this.seen > 0)
        const id = foreground ? this.active : this.prefetch.values().next().value
        if (id === undefined) return
        const thread = this.find(id)
        if (!thread) return
        const position = this.positions.get(id)!
        const loading = !foreground || this.needsPage
        this.needsPage = false
        try {
          if (loading) {
            const reply = await this.query(1029, { thread_id: id, message_id: position.cursor })
            const current = this.find(id)
            if (!this.online) return
            if (!current || this.positions.get(id) !== position) continue
            const page = historyPage(reply, thread, this.uid, position.cursor)
            position.cursor = page.last
            if (!page.more) this.prefetch.delete(id)
            if (page.more && id === this.active) this.needsPage = true
            this.merge(current, page.entries, 'history', page.more ? 'loading' : 'ready')
          } else {
            const through = this.seen
            if (!thread.unread || thread.sync !== 'ready') {
              this.seen = 0
              continue
            }
            const body = { uid: this.uid, thread_id: id, last_read_message_id: through }
            const reply = await this.query(1039, body)
            if (reply.error !== 0 || reply.uid !== this.uid || reply.thread_id !== id ||
                reply.last_read_message_id !== through) throw new Error()
            const current = this.find(id)
            if (!this.online) return
            if (!current || this.positions.get(id) !== position) continue
            position.covered = Math.max(position.covered, through)
            const unread = current.messages.filter(m => !m.mine && m.id > position.covered).length
            this.publish(current, { unread })
            if (this.active === id && this.seen === through) this.seen = 0
          }
        } catch {
          if (!this.online) return
          if (this.positions.get(id) !== position) continue
          const current = this.find(id)
          if (current) this.publish(current, { sync: loading ? 'error' : 'readError' })
          this.prefetch.delete(id)
          if (id === this.active) this.seen = 0
        }
      }
    } finally {
      this.running = false
    }
  }

  send(threadId: number, text: string, files: readonly FileInfo[] = []) {
    const thread = this.find(threadId)
    if (!this.online || !thread || !canMessage(thread.peer) || this.closed.aborted ||
        (!text.trim() && !files.length) || textProblem(text) || files.some(file => !validFile(file)) ||
        new Set(files.map(file => file.id)).size !== files.length) return false
    // 每条独立确认和重试，避免多附件共用一帧或一个超时计时器。
    if (text.trim()) {
      const id = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, '0')).join('')
      this.transmit(thread, id, text)
    }
    for (const file of files) this.transmit(this.find(threadId)!, file.id, fileContent(file), file)
    return true
  }

  retry(threadId: number, id: string) {
    const thread = this.find(threadId)
    const message = thread?.messages.find(m => m.id === id)
    if (!this.online || !thread || !canMessage(thread.peer) || !message ||
        !('state' in message) || message.state === 'sending') return
    this.transmit(thread, id, message.text, message.file)
  }

  private transmit(thread: Conversation, id: string, text: string, file?: FileInfo) {
    const pending: Message = { id, text, mine: true, time: '', state: 'sending', ...(file && { file }) }
    const messages = [...thread.messages]
    const index = messages.findIndex(m => m.id === id)
    if (index < 0) messages.push(pending)
    else messages[index] = pending
    try {
      this.write({
        thread_id: thread.id, fromuid: this.uid, touid: thread.peer.id,
        text_array: [{ unique_id: id, content: text }],
      })
      this.timers.set(id, window.setTimeout(() => {
        this.timers.delete(id)
        const current = this.find(thread.id)
        if (current) this.publish(current, { messages: current.messages.map(m =>
          m.id === id ? { ...pending, state: 'timeout' } : m) })
      }, 15000))
    } catch {
      pending.state = 'failed'
    }
    this.publish(thread, { messages })
  }

  receive(id: 1018 | 1019, body: Body) {
    const mine = id === 1018
    if (mine && this.online && body.error === 1017 && body.fromuid === this.uid &&
        body.chat_datas === undefined && typeof body.thread_id === 'number') {
      const thread = this.find(body.thread_id)
      if (thread && thread.peer.id === body.touid) this.onInactive?.(thread.peer.id)
      return
    }
    if (mine && this.online && (body.error === 1001 || body.error === 1013) &&
        body.fromuid === this.uid && typeof body.thread_id === 'number' && typeof body.unique_id === 'string') {
      const thread = this.find(body.thread_id)
      const key = body.unique_id
      if (thread && thread.peer.id === body.touid && thread.messages.some(m => m.id === key)) {
        window.clearTimeout(this.timers.get(key))
        this.timers.delete(key)
        this.publish(thread, { messages: thread.messages.map(m =>
          m.id === key ? { ...m, state: 'failed' } : m) })
      }
      return
    }
    // 旧版错误应答可能只有 error，无法关联具体消息，保留各自的超时计时器。
    if (this.closed.aborted || body.error !== 0 || !Array.isArray(body.chat_datas) ||
        (mine ? body.fromuid : body.touid) !== this.uid) return
    if (!this.threads || !this.online) {
      if (!mine) this.early.push(body)
      return
    }
    const thread = this.threads.find(t => t.id === body.thread_id)
    if (thread && thread.peer.id !== (mine ? body.touid : body.fromuid)) return

    const entries: Entry[] = []
    for (const row of body.chat_datas) {
      if (!row || typeof row !== 'object') continue
      const entry = liveEntry(row, mine)
      if (entry) entries.push(entry)
    }
    if (thread) this.merge(thread, entries, mine ? 'ack' : 'push')
    else if (!mine && entries.length && typeof body.thread_id === 'number' &&
             Number.isSafeInteger(body.thread_id) && body.thread_id > 0 &&
             typeof body.fromuid === 'number' && !this.threads.some(t => t.peer.id === body.fromuid)) {
      this.onUnknown?.(body.thread_id, body.fromuid, body)
    }
  }

  private merge(thread: Conversation, entries: Entry[], source: 'ack' | 'push' | 'history',
                sync = thread.sync) {
    const { covered } = this.positions.get(thread.id)!
    let latestId = thread.latestId ?? 0
    let unread = thread.unread ?? 0
    const messages = [...thread.messages]
    let changed = false
    for (const { message, key } of entries) {
      const pending = message.mine && key
        ? messages.findIndex(m => m.id === key && m.text === message.text && m.file?.id === message.file?.id)
        : -1
      if (source === 'ack' && pending < 0) continue
      if (pending >= 0 && key) {
        const timer = this.timers.get(key)
        if (timer !== undefined) window.clearTimeout(timer)
        this.timers.delete(key)
        messages.splice(pending, 1)
        changed = true
      }
      if (messages.some(m => m.id === message.id)) continue
      if (!message.mine && message.id > covered) unread++
      latestId = Math.max(latestId, message.id)
      // 只比较服务端编号，不能用时间或正文去重。尚未确认的消息保留发送顺序。
      let index = pending >= 0 ? pending : source === 'history' ? 0 : messages.length
      for (let i = 0; i < messages.length; i++) {
        const id = messages[i].id
        if (typeof id !== 'number') continue
        if (id > message.id) {
          index = Math.min(index, i)
          break
        }
        index = Math.max(index, i + 1)
      }
      messages.splice(index, 0, message)
      changed = true
    }
    if (changed || sync !== thread.sync) this.publish(thread, { messages, latestId, unread, sync })
  }
}
