import { object, type Body, type Channel } from './channel'
import type { ApplicationList, FriendApplication } from './client'

function cursor(value: unknown) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(value) || BigInt(value) > 9223372036854775807n) {
    throw new Error()
  }
  return value
}

function application(value: unknown, uid: number): FriendApplication {
  const row = object(value)
  const id = row.uid
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || id === uid ||
      typeof row.desc !== 'string' || !Number.isInteger(row.status)) throw new Error()
  const handle = typeof row.lightchat_id === 'string' ? row.lightchat_id.trim() : ''
  const name = typeof row.name === 'string' ? row.name.trim() : ''
  return {
    sender: { id, publicName: name, name: name || handle || `用户 ${id}`, handle, sex: row.sex === 1 || row.sex === 2 ? row.sex : 0 },
    message: row.desc, added: row.status !== 0,
  }
}

// 一个登录会话一份。提示可以单独关闭，待处理记录随快照、推送和审批应答变化。
export class Applications {
  private list: ApplicationList = { state: 'loading', entries: [] }
  private listeners = new Set<() => void>()
  private channel?: Channel
  private live = new Map<number, FriendApplication>()
  private approved = new Map<number, number>()

  constructor(private uid: number) {}

  current = () => this.list
  subscribe = (update: () => void) => {
    this.listeners.add(update)
    return () => this.listeners.delete(update)
  }

  private publish(list: ApplicationList) {
    this.list = list
    for (const listener of this.listeners) listener()
  }

  connect(channel: Channel, login: Body) {
    this.channel = channel
    this.approved.clear()
    void this.load(channel, login)
  }

  retry = () => {
    if (this.list.state !== 'error' || !this.channel || this.channel.closed.aborted) return
    void this.load(this.channel)
  }

  hasApproval(id: number, confirmation = 0) {
    const latest = this.approved.get(id)
    return latest !== undefined && latest >= confirmation
  }

  markAdded(id: number, confirmation: number) {
    // 1015 只改变已有的反向申请。其余申请可能在尚未返回的后续页里。
    this.approved.set(id, confirmation)
    const entry = this.list.entries.find(item => item.sender.id === id)
    if (entry && !entry.added) this.receive({ ...entry, added: true })
  }

  receive(entry: FriendApplication) {
    const id = entry.sender.id
    if (!entry.added) this.approved.delete(id)
    if (this.list.state === 'loading') this.live.set(id, entry)
    const entries = new Map(this.list.entries.map(item => [item.sender.id, item]))
    entries.set(id, entry)
    this.publish({ state: this.list.state, entries: [...entries.values()] })
  }

  private async load(channel: Channel, login?: Body) {
    this.live.clear()
    this.publish({ ...this.list, state: 'loading' })
    const entries = new Map<number, FriendApplication>()
    let after = '0'
    let page = login
    try {
      for (;;) {
        page ??= await channel.request(1047, { uid: this.uid, apply_cursor: after })
        if (channel.closed.aborted || channel !== this.channel) return
        if (page.error !== 0 || page.uid !== this.uid || page.apply_error !== undefined) throw new Error()
        const rows = page.apply_list === undefined ? [] : page.apply_list
        if (!Array.isArray(rows) || rows.length > 10) throw new Error()
        for (const row of rows) {
          const entry = application(row, this.uid)
          entries.set(entry.sender.id, entry)
        }
        // 旧登录应答只有 apply_list。新协议允许登录帧装不下首条时从零补取。
        if (page === login && page.apply_more === undefined) break
        if (typeof page.apply_more !== 'boolean') throw new Error()
        const next = cursor(page.apply_cursor)
        if (rows.length) {
          if (BigInt(next) <= BigInt(after)) throw new Error()
        } else if (next !== after || (page.apply_more && page !== login)) {
          throw new Error()
        }
        if (!page.apply_more) break
        after = next
        page = undefined
      }
      // 分页与 1011 会交错，同一人的在线更新优先于在途快照。
      for (const [id, entry] of this.live) entries.set(id, entry)
      this.live.clear()
      for (const [id, entry] of entries) {
        if (this.approved.has(id)) entries.set(id, { ...entry, added: true })
      }
      this.publish({ state: 'ready', entries: [...entries.values()] })
    } catch {
      if (channel.closed.aborted || channel !== this.channel) return
      this.live.clear()
      this.publish({ ...this.list, state: 'error' })
    }
  }

  close() {
    this.channel = undefined
    this.approved.clear()
    this.live.clear()
    this.listeners.clear()
    this.list = { state: 'ready', entries: [] }
  }
}
