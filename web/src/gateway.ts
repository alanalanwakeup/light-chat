import {
  SessionReplaced, friendTextProblem, HandleError, AvatarAuthorizationError, normalizeHandle, profileNameProblem, accountProblem, validCodeEmail,
  type ProfileEdit, type Account, type ChatClient, type Conversation, type FriendNotice, type SearchResult, type Session,
} from './client'
import { AvatarCache, downloadableAvatar, uploadedAvatar } from './avatars'
import { maxBytes } from './attachments'
import { Downloads } from './downloads'
import type { UploadFile } from './uploads'
import { Applications } from './applications'
import { approvalEntries, parseThreadPreview } from './history'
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
  const account: Account = { id, name: remark || name || handle || `用户 ${id}`, handle }
  const image = typeof data.icon === 'string' && /^:\/res\/head_([1-5])\.jpg$/.exec(data.icon)
  if (image) account.portrait = Number(image[1]) - 1
  if (useRemark) {
    if (downloadableAvatar(data.icon)) account.avatarUrl = data.icon
    account.remark = remark
    account.publicName = name
    account.sex = data.sex === 1 || data.sex === 2 ? data.sex : 0
    account.relation = data.relation_active === false ? 'inactive' : 'active'
  }
  return account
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
      const peer = peers.get(other) ?? { id: other, name: `用户 ${other}`, relation: 'inactive' as const }
      const latestId = row.latest_message_id === 0 ? 0 : positive(row.latest_message_id)
      const unread = row.unread_count === 0 || row.unread_count === undefined ? 0 : positive(row.unread_count)
      if (unread > latestId) throw new Error()
      const preview = parseThreadPreview(latestId, row.preview)
      items.push({ id, peer, messages: [], hasHistory: latestId > 0, latestId, unread, preview })
      cursor = id
    }
    if (!page.load_more) return items
    if (cursor <= start || page.next_last_id !== cursor) throw new Error()
  }
}

const retryDelays = [1000, 2000, 4000, 8000, 16000]

function nextHandleDate(data: Body) {
  const date = data.lightchat_id_next_update_date
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return
  const value = new Date(date)
  if (Number.isFinite(value.getTime()) && value.toISOString().startsWith(date)) return date
}

const pngPrefix = 'data:image/png;base64,'
function validPng(value: string) {
  return value.startsWith(pngPrefix + 'iVBORw0KGgo') &&
    value.length - pngPrefix.length <= 4 * Math.ceil(2 * 1024 * 1024 / 3)
}

function keepAvatar(account: Account, previous: Account) {
  account.portrait = previous.portrait
  account.avatarUrl = previous.avatarUrl
  account.avatarPreview = previous.avatarPreview
}

function ownProfile(data: Body, previous?: Account): Account {
  const account: Account = { ...profile(data), sex: data.sex === 1 || data.sex === 2 ? data.sex : 0,
    nextHandleDate: nextHandleDate(data) }
  if (downloadableAvatar(data.icon)) {
    account.avatarUrl = data.icon
    if (previous?.avatarUrl === data.icon) account.avatarPreview = previous.avatarPreview
  }
  return account
}

function identity(login: Body, uid: number, previous?: Account) {
  if (login.error !== 0 || login.uid !== uid) throw new Error()
  return {
    account: ownProfile(login, previous),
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
  private notices: FriendNotice[] = []
  private noticeListeners = new Set<() => void>()
  private applying = new Set<number>()
  private saving = new Map<number, Promise<void>>()
  private opening = new Map<number, Promise<number>>()
  private discovering = new Map<number, Promise<Conversation[]>>()
  readonly avatars: AvatarCache
  readonly applications: Applications
  readonly messaging: TextChat
  account: Account
  contacts: readonly Account[]

  readonly friendNotices = {
    current: () => this.notices[0],
    subscribe: (listener: () => void) => {
      this.noticeListeners.add(listener)
      return () => this.noticeListeners.delete(listener)
    },
    dismiss: () => {
      this.notices.shift()
      for (const listener of this.noticeListeners) listener()
    },
  }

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
    this.avatars = new AvatarCache(uid, () => this.ticket)
    this.applications = new Applications(uid)
    this.messaging = new TextChat(uid, body => this.channel.send(1017, body), this.closed,
      (id, body) => this.channel.request(id, body))
    this.messaging.onUnknown = (id, sender, push) => void this.discover(id, sender, push)
    this.messaging.onInactive = id => {
      const friend = this.friend(id)
      if (friend) this.updateFriend({ ...friend, relation: 'inactive' })
    }
    this.watch(channel)
    this.start(channel, login)
  }

  private watch(channel: Channel) {
    channel.closed.addEventListener('abort', () => {
      if (this.closed.aborted || this.channel !== channel) return
      if (channel.permanent) return this.close()
      // 离线期间消息可能已更新，重连后通过申请列表恢复。
      this.notices = []
      for (const listener of this.noticeListeners) listener()
      this.applying.clear()
      this.saving.clear()
      this.opening.clear()
      this.discovering.clear()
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

  private start(channel: Channel, login: Body) {
    this.applications.connect(channel, login)
    channel.listenForFriendRequests(body => {
      const id = body.applyuid
      if (body.error !== 0 || (body.touid !== undefined && body.touid !== this.uid) ||
          typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || id === this.uid ||
          typeof body.desc !== 'string' || friendTextProblem(body.desc, '验证消息')) return
      // 同一连接上迟到的 1011 不能让已通过的好友重新变成待处理。
      const peer = this.friend(id)
      if (this.connected && peer && peer.relation !== 'inactive' &&
          (this.applications.hasApproval(id) ||
           this.applications.current().entries.some(item => item.sender.id === id && item.added))) return
      const sender = profile({ uid: id, name: body.name, lightchat_id: body.lightchat_id })
      const notice = { sender, message: body.desc.trim() }
      const sex = body.sex === 1 || body.sex === 2 ? body.sex : 0
      const publicName = typeof body.name === 'string' ? body.name.trim() : ''
      this.applications.receive({ sender: { ...sender, publicName, sex }, message: notice.message, added: false })
      this.notices = [notice, ...this.notices.filter(item => item.sender.id !== id)]
      for (const listener of this.noticeListeners) listener()
    })
    channel.onText = (id, body) => this.messaging.receive(id, body)
    channel.startHeartbeat()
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
      channel = new Channel(new WebSocket(this.url), this.uid)
    } catch {
      return this.schedule()
    }
    this.channel = channel
    this.watch(channel)
    try {
      const login = await channel.request(1005, { uid: this.uid, token: this.ticket })
      if (channel.closed.aborted) return
      if (login.error === 1002) return channel.close() // 节点暂时无法完成登录。
      const info = identity(login, this.uid, this.account)
      this.start(channel, login)
      const items = await loadThreads(channel, this.uid, info.contacts)
      if (channel.closed.aborted) return
      this.account = info.account
      this.contacts = info.contacts
      this.downloads.retain(this.contacts)
      this.avatars.retain([this.account, ...this.contacts])
      this.attempt = 0
      this.initializeThreads(channel, items)
      this.setConnected(true)
    } catch {
      // 传输中断由 watch 处理。仍在线时的鉴权拒绝或异常数据不能自动重试。
      if (!channel.closed.aborted) this.close()
    }
  }

  private initializeThreads(channel: Channel, items: Conversation[]) {
    this.messaging.initialize(items)
    channel.listenForApprovals(body => {
      if (channel.closed.aborted || body.touid !== this.uid) return
      try {
        const id = positive(body.fromuid)
        if (id === this.uid || id > 2147483647) return
        this.acceptFriend(body, this.uid, id)
      } catch {
        // 忽略错投、损坏或与会话成员冲突的通知，不影响在途请求。
      }
    })
    return this.messaging.current!
  }

  conversations() {
    if (this.messaging.current) return Promise.resolve(this.messaging.current)
    if (!this.connected || this.closed.aborted) return Promise.reject(new Error())
    const channel = this.channel
    // React 严格模式可能在上次加载完成前重新订阅。
    this.loading ??= loadThreads(channel, this.uid, this.contacts).then(items => {
      if (channel.closed.aborted) throw new Error()
      return this.initializeThreads(channel, items)
    }).finally(() => { this.loading = undefined })
    return this.loading
  }

  private friend(id: number) {
    return this.contacts.find(person => person.id === id)
  }

  private updateFriend(peer: Account) {
    this.contacts = this.friend(peer.id)
      ? this.contacts.map(person => person.id === peer.id ? peer : person)
      : [...this.contacts, peer]
    this.avatars.retain([this.account, ...this.contacts])
    this.messaging.updatePeer(peer)
  }

  async searchUser(value: string): Promise<SearchResult> {
    const channel = this.channel
    if (channel.closed.aborted || !this.connected) throw new Error()
    const key = value.trim()
    if (!/^[a-z0-9]{1,20}$/i.test(key)) return { kind: 'missing' }
    // 1007 的 uid 是原始搜索词。前导零可能属于另一个人的完整 LightChat ID。
    const before = this.contacts
    const result = await channel.request(1007, { uid: key })
    if (channel.closed.aborted) throw new Error()
    if (result.error === 1011) return { kind: 'missing' }
    if (result.error !== 0 || typeof result.relation_active !== 'boolean' ||
        typeof result.name !== 'string' || typeof result.lightchat_id !== 'string') throw new Error()
    const user = profile(result)
    const numericMatch = /^[0-9]+$/.test(key) && user.id === Number(key)
    if (!user.handle || user.id > 2147483647 ||
        (user.handle.toLowerCase() !== key.toLowerCase() && !numericMatch)) throw new Error()
    if (user.id === this.uid) return { kind: 'self' }
    const peer = this.friend(user.id)
    if (peer) {
      // 查找期间到达的通过通知优先于旧的查询结果。否则以本次查到的关系为准。
      const approved = peer.relation === 'active' && this.applications.hasApproval(user.id) && !before.includes(peer)
      if (result.relation_active || approved) return { kind: 'friend', id: user.id }
      if (peer.relation === 'active') this.updateFriend({ ...peer, relation: 'inactive' })
    }
    user.publicName = result.name.trim()
    return { kind: 'stranger', user }
  }

  async applyFriend(id: number, message: string, value: string): Promise<'sent' | 'friends'> {
    const channel = this.channel
    const applyname = message.trim()
    const remark = value.trim()
    if (!this.connected || channel.closed.aborted || this.applying.has(id) || id === this.uid ||
        !Number.isInteger(id) || id <= 0 || id > 2147483647 ||
        friendTextProblem(applyname, '验证消息') || friendTextProblem(remark)) throw new Error()

    this.applying.add(id)
    try {
      const result = await channel.request(1009, { uid: this.uid, touid: id, applyname, remark })
      // 旧版 1010 只有 error。若携带双方编号，也必须匹配当前申请。
      if (channel.closed.aborted || (result.uid !== undefined && result.uid !== this.uid) ||
          (result.touid !== undefined && result.touid !== id)) throw new Error()
      if (result.error === 1017) return 'friends'
      if (result.error !== 0) throw new Error()
      return 'sent'
    } finally {
      if (this.channel === channel) this.applying.delete(id)
    }
  }

  // 审批、删除和修改备注都会更新本方的联系人，关系查询必须等写入结束。
  private async trackSave(id: number, save: Promise<void>) {
    this.saving.set(id, save)
    try {
      await save
    } finally {
      if (this.saving.get(id) === save) this.saving.delete(id)
    }
  }

  async approveFriend(id: number, value: string) {
    const channel = this.channel
    const remark = value.trim()
    const list = this.applications.current()
    if (!this.connected || channel.closed.aborted || !this.messaging.current ||
        this.saving.has(id) || id === this.uid ||
        !Number.isInteger(id) || id <= 0 || id > 2147483647 || friendTextProblem(remark) ||
        list.state !== 'ready' || !list.entries.some(item => item.sender.id === id && !item.added)) throw new Error()

    const save = channel.request(1013, { fromuid: this.uid, touid: id, remark }).then(result => {
      if (channel.closed.aborted || result.uid !== id || result.remark !== remark) throw new Error()
      this.acceptFriend(result, id, this.uid)
    })
    return this.trackSave(id, save)
  }

  private acceptFriend(body: Body, applicant: number, approver: number) {
    const id = applicant === this.uid ? approver : applicant
    if (body.error !== 0 || typeof body.remark !== 'string' || friendTextProblem(body.remark) ||
        typeof body.name !== 'string' || typeof body.lightchat_id !== 'string' ||
        !body.lightchat_id.trim() || body.relation_active === false) throw new Error()
    const peer = profile({ ...body, uid: id }, true)
    const threadId = positive(body.thread_id)
    const read = body.last_read_message_id
    const through = read === undefined || read === 0 ? 0 : positive(read)
    const entries = approvalEntries(body, threadId, this.uid, applicant, approver)
    // 重复投递不能覆盖后来修改的备注。同一对用户再次通过会有新的确认消息编号。
    const confirmation = entries.at(-1)?.message.id ?? 0
    if (applicant === this.uid && this.applications.hasApproval(id, confirmation)) return
    this.messaging.acceptThread(threadId, peer, through, entries)
    this.updateFriend(peer)
    this.notices = this.notices.filter(item => item.sender.id !== id)
    this.applications.markAdded(id, confirmation)
    for (const listener of this.noticeListeners) listener()
  }

  readonly downloads = new Downloads((path, message, cancelled) => {
    if (!this.connected) throw new Error()
    return requestJson(path, {
      mode: 'same-origin',
      headers: {
        Authorization: 'Bearer ' + this.ticket, 'X-LightChat-Uid': String(this.uid),
        'X-LightChat-Message': String(message),
      },
    }, AbortSignal.any([cancelled, this.channel.closed]))
  })

  uploadFile: UploadFile = async (id, file, cancelled, progress) => {
    if (!this.connected || file.size < 1 || file.size > maxBytes) throw new Error()
    const signal = AbortSignal.any([cancelled, this.channel.closed])
    const fields = {
      uid: this.uid, token: this.ticket, unique_id: id, file_id: id, file_name: file.name, file_size: file.size,
    }
    function confirmed(reply: Body, expected?: number) {
      const offset = reply.offset
      if (reply.error !== 0 || reply.unique_id !== id || reply.file_id !== id ||
          reply.file_name !== file.name || reply.file_size !== file.size ||
          typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > file.size ||
          (expected !== undefined && offset !== expected) || reply.complete !== (offset === file.size)) {
        throw new Error()
      }
      progress(offset)
      return offset
    }
    let offset = confirmed(await post('/file/upload/init', fields, signal))
    while (offset < file.size) {
      signal.throwIfAborted()
      const end = Math.min(offset + 16 * 1024, file.size)
      const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer())
      if (bytes.length !== end - offset) throw new Error()
      const data = btoa(String.fromCharCode(...bytes))
      offset = confirmed(await post('/file/upload/chunk', { ...fields, offset, category: 'file', data }, signal), end)
    }
  }

  async uploadAvatar(png: string) {
    const channel = this.channel
    if (!this.connected || !validPng(png)) throw new Error()
    const result = await post('/avatar/upload', {
      uid: this.uid, token: this.ticket, file_id: '', file_name: 'avatar.png', data: png.slice(pngPrefix.length),
    }, channel.closed)
    if (result.error !== 0 || !uploadedAvatar(result.media_url) || result.media_url !== 'media://avatar/' + result.file_id ||
        result.file_name !== 'avatar.png' || positive(result.file_size) > 2 * 1024 * 1024) throw new Error()
    return result.media_url
  }

  async updateProfile(edit: ProfileEdit) {
    const channel = this.channel
    if (!this.connected || channel.closed.aborted || this.saving.has(this.uid)) throw new Error()
    let change: ProfileEdit
    if (edit.avatar) {
      if (!uploadedAvatar(edit.avatar.url) || !validPng(edit.avatar.png) || Object.keys(edit).length !== 1) throw new Error()
      change = { avatar: edit.avatar }
    } else if (typeof edit.handle === 'string') {
      const handle = normalizeHandle(edit.handle)
      if (!handle || edit.sex !== undefined || edit.name !== undefined) throw new Error()
      change = { handle }
    } else if (typeof edit.name === 'string') {
      if (edit.sex !== undefined || profileNameProblem(edit.name)) throw new Error()
      change = { name: edit.name.trim() }
    } else {
      if (edit.sex !== 0 && edit.sex !== 1 && edit.sex !== 2) throw new Error()
      change = { sex: edit.sex }
    }
    const fields = change.avatar ? { icon: change.avatar.url } :
      change.handle ? { lightchat_id: change.handle } : change
    const save = channel.request(1037, { uid: this.uid, ...fields }).then(result => {
      if (channel.closed.aborted || (result.uid !== undefined && result.uid !== this.uid)) throw new Error()
      if (change.avatar && result.error === 1011) throw new AvatarAuthorizationError()
      if (change.handle && result.error === 1016) throw new HandleError('LightChat ID 已被占用')
      if (change.handle && result.error === 1015) {
        const date = nextHandleDate(result)
        if (date) {
          this.account = { ...this.account, nextHandleDate: date }
          for (const listener of this.listeners) listener()
        }
        throw new HandleError('LightChat ID 一年内只能修改一次' + (date ? '，下次可修改日期：' + date : ''))
      }
      if (result.error !== 0 || result.uid !== this.uid ||
          result.lightchat_id !== (change.handle ?? this.account.handle) || typeof result.name !== 'string' ||
          result.name.trim() !== (change.name ?? this.account.name) ||
          result.sex !== (change.sex ?? this.account.sex)) throw new Error()
      const updated = ownProfile(result, this.account)
      if (change.avatar) {
        if (updated.avatarUrl !== change.avatar.url) throw new Error()
        updated.avatarPreview = change.avatar.png
      } else if (result.icon === undefined) {
        // 非头像修改的 1038 在帧长不足时会省略 icon。只有明确的空串才清空原图。
        keepAvatar(updated, this.account)
      }
      if (updated.handle !== this.account.handle && !updated.nextHandleDate) throw new Error()
      this.account = updated
      this.avatars.retain([this.account, ...this.contacts])
      for (const listener of this.listeners) listener()
    })
    return this.trackSave(this.uid, save)
  }

  async deleteFriend(id: number) {
    const channel = this.channel
    if (!this.connected || channel.closed.aborted || !this.messaging.current || this.saving.has(id) ||
        id === this.uid || this.friend(id)?.relation !== 'active') throw new Error()

    const save = channel.request(1043, { uid: this.uid, friend_id: id }).then(result => {
      if (channel.closed.aborted || result.uid !== this.uid || result.friend_id !== id ||
          result.error !== 0) throw new Error()
      this.contacts = this.contacts.filter(peer => peer.id !== id)
      this.avatars.retain([this.account, ...this.contacts])
      this.downloads.retain(this.contacts)
      this.messaging.removePeer(id)
    })
    return this.trackSave(id, save)
  }

  async updateRemark(id: number, value: string) {
    const channel = this.channel
    const remark = value.trim()
    if (this.saving.has(id) || !this.connected || channel.closed.aborted || id === this.uid ||
        this.friend(id)?.relation !== 'active' || friendTextProblem(remark)) throw new Error()

    const save = channel.request(1041, { uid: this.uid, friend_id: id, remark }).then(result => {
      const peer = this.friend(id)
      if (!peer || channel.closed.aborted || result.uid !== this.uid || result.friend_id !== id) throw new Error()
      if (result.error === 1017) this.updateFriend({ ...peer, relation: 'inactive' })
      if (result.error !== 0 || result.remark !== remark) throw new Error()
      this.updateFriend({ ...peer, remark, name: remark })
    })
    return this.trackSave(id, save)
  }

  async refreshFriend(id: number) {
    const channel = this.channel
    // 避免切回页面触发的 1045 在写入完成前取走旧备注。
    const save = this.saving.get(id)
    if (save) await save.catch(() => {})
    const peer = this.friend(id)
    if (!peer || id === this.uid || !this.connected || channel.closed.aborted) return false
    const checking: Account = { ...peer, relation: 'checking' }
    this.updateFriend(checking)
    try {
      const result = await channel.request(1045, { uid: this.uid, friend_id: id })
      // 重连、更新的查询或发送被拒都可以使旧应答失效。
      if (channel.closed.aborted || this.friend(id) !== checking) return false
      if (result.error !== 0 || result.uid !== this.uid || result.friend_id !== id ||
          typeof result.relation_active !== 'boolean') throw new Error()
      if (!result.relation_active) {
        this.updateFriend({ ...peer, relation: 'inactive' })
        return false
      }
      // 1046 可能只有关系状态。缺少的字段沿用原资料，不能用备注填充公开名字。
      const updated = profile({
        uid: id, remark: peer.remark, icon: result.icon,
        name: result.name ?? peer.publicName, lightchat_id: result.lightchat_id ?? peer.handle,
        sex: result.sex === undefined ? peer.sex : result.sex,
      }, true)
      if (result.icon === undefined) keepAvatar(updated, peer)
      this.updateFriend(updated)
      return true
    } catch {
      if (!channel.closed.aborted && this.friend(id) === checking) {
        this.updateFriend({ ...peer, relation: 'error' })
      }
      return false
    }
  }

  openChat(friendId: number) {
    const pending = this.opening.get(friendId)
    if (pending) return pending
    const request = this.getOrCreate(friendId).finally(() => {
      if (this.opening.get(friendId) === request) this.opening.delete(friendId)
    })
    this.opening.set(friendId, request)
    return request
  }

  private async getOrCreate(id: number) {
    const channel = this.channel
    if (!this.messaging.current || !await this.refreshFriend(id) || channel.closed.aborted) throw new Error()
    const existing = this.messaging.current.find(thread => thread.peer.id === id)
    if (existing) return existing.id
    const result = await channel.request(1027, { uid: this.uid, other_id: id })
    const peer = this.friend(id)
    if (channel.closed.aborted || result.uid !== this.uid || result.other_id !== id ||
        peer?.relation !== 'active') throw new Error()
    if (result.error === 1017) this.updateFriend({ ...peer, relation: 'inactive' })
    if (result.error !== 0) throw new Error()
    const threadId = positive(result.thread_id)
    this.messaging.addThread({ id: threadId, peer, messages: [], unread: 0, latestId: 0 })
    return threadId
  }

  // 首次来信可能早于本地建聊应答。只合并服务端确认属于当前双方的线程，不覆盖其他会话。
  private async discover(id: number, sender: number, push: Body) {
    const channel = this.channel
    if (!this.friend(sender) || sender === this.uid || channel.closed.aborted) return
    let request = this.discovering.get(id)
    if (!request) {
      request = loadThreads(channel, this.uid, this.contacts)
      this.discovering.set(id, request)
    }
    try {
      const items = await request
      const item = items.find(thread => thread.id === id && thread.peer.id === sender)
      const peer = this.friend(sender)
      if (!item || !peer || channel.closed.aborted) return
      this.messaging.addThread({ ...item, peer })
      this.messaging.receive(1019, push)
    } catch {
      // 无法核实的推送不展示。后续推送或重连时可重新拉取列表。
    } finally {
      if (this.discovering.get(id) === request) this.discovering.delete(id)
    }
  }

  close() {
    if (this.closed.aborted) return
    window.clearTimeout(this.retryTimer)
    this.connected = false
    this.ticket = ''
    this.downloads.retain([])
    this.avatars.retain([])
    this.listeners.clear()
    this.applications.close()
    this.noticeListeners.clear()
    this.notices = []
    this.lifetime.abort(this.channel.closed.reason)
    this.channel.close()
  }
}

function post(path: string, body: Body, signal: AbortSignal) {
  return requestJson(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }, signal)
}

async function requestJson(path: string, options: RequestInit, signal: AbortSignal) {
  const http = new AbortController()
  const cancel = () => http.abort()
  signal.throwIfAborted()
  signal.addEventListener('abort', cancel)
  const timer = window.setTimeout(cancel, 15000)
  let result: Body
  try {
    const response = await fetch(path, {
      ...options,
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
  return result
}

export const gateway: ChatClient = {
  async requestCode(address, signal) {
    const email = address.trim()
    if (!validCodeEmail(email)) throw new Error()
    const result = await post('/get_varifycode', { email }, signal)
    if (result.email !== email || Object.keys(result).length !== 2) throw new Error()
    if (result.error === 3) return 'cooldown'
    if (result.error !== 0) throw new Error()
    return 'sent'
  },

  async resetPassword(input, signal) {
    if (accountProblem(input)) throw new Error()
    const { handle, email, password, code } = input
    const result = await post('/reset_pwd', {
      user: handle, email, passwd: password, varifycode: code,
    }, signal)
    if (Object.keys(result).length === 1) {
      if (result.error === 1003) return 'expired'
      if (result.error === 1004) return 'wrong'
      if (result.error === 1007) return 'identity'
    }
    if (result.error !== 0 || Object.keys(result).length !== 3 || result.email !== email ||
        result.lightchat_id !== handle) throw new Error()
    return 'reset'
  },

  async register(input, signal) {
    if (accountProblem(input)) throw new Error()
    const { name, email, password, confirm, code } = input
    const icon = ':/res/head_' + (1 + Math.floor(Math.random() * 5)) + '.jpg'
    const result = await post('/user_register', {
      name, email, passwd: password, confirm, sex: 0, icon, varifycode: code,
    }, signal)
    if (Object.keys(result).length === 1) {
      if (result.error === 1003) return 'expired'
      if (result.error === 1004) return 'wrong'
      if (result.error === 1005) return 'duplicate'
      if (result.error === 1006) return 'mismatch'
    }
    if (result.error !== 0 || Object.keys(result).length !== 6 || result.email !== email ||
        result.name !== name || result.icon !== icon || positive(result.uid) > 2147483647 ||
        typeof result.lightchat_id !== 'string' || !/^[a-z0-9]{8,12}$/.test(result.lightchat_id)) throw new Error()
    return 'created'
  },

  async login({ email, password }, signal) {
    const result = await post('/user_login', { email, passwd: password }, signal)
    const { token, ws_path: path } = result
    if (result.error !== 0 || typeof token !== 'string' || !token ||
        typeof path !== 'string' || !/^\/ws\/[A-Za-z0-9_-]+$/.test(path)) throw new Error()
    const uid = positive(result.uid)
    const url = new URL(path, window.location.origin)
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const channel = new Channel(new WebSocket(url), uid)
    const close = () => channel.close()
    signal.addEventListener('abort', close)
    try {
      const login = await channel.request(1005, { uid, token })
      return new OnlineSession(channel, url, uid, token, login)
    } catch (error) {
      channel.close()
      // 节点已绑定账号时，1021 可能早于 1006 到达。
      if (channel.closed.reason instanceof SessionReplaced) throw channel.closed.reason
      throw error
    } finally {
      signal.removeEventListener('abort', close)
    }
  },
}
