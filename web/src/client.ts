import type { FileInfo } from './attachments'
import type { Downloads } from './downloads'
import type { UploadFile } from './uploads'
import type { AvatarCache } from './avatars'

export interface Credentials {
  email: string
  password: string
}

export interface Account {
  id: number
  // name 是列表和标题使用的显示名，好友有备注时会与公开名字不同。
  name: string
  publicName?: string
  portrait?: number
  avatarUrl?: string
  avatarPreview?: string
  sex?: 0 | 1 | 2
  handle?: string
  nextHandleDate?: string
  remark?: string
  relation?: 'checking' | 'active' | 'inactive' | 'error'
}

// 确认前以客户端 unique_id 标识，确认后统一使用服务端 message_id。
export interface StoredMessage {
  file?: FileInfo
  id: number
  mine: boolean
  text: string
  time: string
}

export type Message = StoredMessage | {
  file?: FileInfo
  id: string
  mine: true
  text: string
  time: string
  state: 'sending' | 'timeout' | 'failed'
}

export interface Conversation {
  id: number
  peer: Account
  hasHistory?: boolean
  latestId?: number
  // 1026 只用于会话行，不计入历史、已读或下载权限。
  preview?: { id: number, time: string, text: string, file?: { name: string } }
  unread?: number
  sync?: 'loading' | 'ready' | 'error' | 'readError'
  messages: readonly Message[]
}

export interface Messaging {
  subscribe(listener: (items: readonly Conversation[]) => void): () => void
  send(threadId: number, text: string, files?: readonly FileInfo[]): boolean
  retry(threadId: number, uniqueId: string): void
  view(threadId?: number): void
  markRead(threadId: number, through: number): void
}

// 1009、1013 与 1041 使用去掉首尾空白后的单行文本，按 UTF-8 字节数计长。
export function friendTextProblem(value: string, label: '验证消息' | '备注' = '备注') {
  const text = value.trim()
  if (!text) return label + '不能为空'
  if (/[\0\r\n\uD800-\uDFFF]/u.test(text)) return label + '中包含无效字符'
  if (new TextEncoder().encode(text).length > 255) return label + '不能超过 255 字节'
  return ''
}

export type SearchResult =
  | { kind: 'self' }
  | { kind: 'missing' }
  | { kind: 'friend', id: number }
  | { kind: 'stranger', user: Account }

export interface FriendNotice {
  sender: Account
  message: string
}

export interface FriendApplication extends FriendNotice {
  added: boolean
}

export interface ApplicationList {
  state: 'loading' | 'ready' | 'error'
  entries: readonly FriendApplication[]
}

export function profileNameProblem(value: string) {
  const name = value.trim()
  if (!name) return '名字不能为空'
  if (/[\0\r\n\uD800-\uDFFF]/u.test(name)) return '名字中包含无效字符'
  // Qt 的 QString::size 与 JS 的 length 都按 UTF-16 码元计数。服务端另按字节校验。
  if (name.length > 32) return '名字不能超过 32 个字符'
  if (new TextEncoder().encode(name).length > 64) return '名字不能超过 64 个 UTF-8 字节'
  return ''
}

export function normalizeHandle(value: string) {
  const id = value.trim().toLowerCase()
  return /^[a-z0-9]{8,12}$/.test(id) ? id : ''
}

export class SessionReplaced extends Error {}
export class HandleError extends Error {}
export class AvatarAuthorizationError extends Error {}

export type ProfileEdit =
  | { name: string, sex?: never, handle?: never, avatar?: never }
  | { sex: 0 | 1 | 2, name?: never, handle?: never, avatar?: never }
  | { handle: string, name?: never, sex?: never, avatar?: never }
  | { avatar: { url: string, png: string }, name?: never, handle?: never, sex?: never }

export interface Session {
  readonly avatars?: AvatarCache
  downloads?: Downloads
  uploadFile?: UploadFile
  uploadAvatar?(png: string): Promise<string>
  updateProfile?(edit: ProfileEdit): Promise<void>
  applications?: {
    current(): ApplicationList
    subscribe(listener: () => void): () => void
    retry(): void
  }
  friendNotices?: {
    current(): FriendNotice | undefined
    subscribe(listener: () => void): () => void
    dismiss(): void
  }
  approveFriend?(id: number, remark: string): Promise<void>
  applyFriend?(id: number, message: string, remark: string): Promise<'sent' | 'friends'>
  searchUser?(key: string): Promise<SearchResult>
  deleteFriend?(friendId: number): Promise<void>
  updateRemark?(friendId: number, remark: string): Promise<void>
  refreshFriend?(friendId: number): Promise<boolean>
  openChat?(friendId: number): Promise<number>
  account: Account
  contacts: readonly Account[]
  demo?: boolean
  messaging?: Messaging
  connection?: {
    online(): boolean
    subscribe(listener: () => void): () => void
  }
  closed: AbortSignal
  conversations(): Promise<readonly Conversation[]>
  close(): void
}

export function validCodeEmail(value: string) {
  const [local, domain, extra] = value.split('@')
  if (extra !== undefined || !domain?.includes('.') || value.length > 254 ||
      !local || local.length > 64 || /[^a-z0-9._+-]/i.test(local) ||
      local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false
  return domain.split('.').every(part => part.length > 0 && part.length <= 63 &&
    !/[^a-z0-9-]/i.test(part) && !part.startsWith('-') && !part.endsWith('-'))
}

export interface Registration extends Credentials {
  name: string
  confirm: string
  code: string
}

export interface PasswordReset extends Credentials {
  handle: string
  code: string
}

export function accountProblem(input: Registration | PasswordReset) {
  const { email, password, code } = input
  if ('name' in input) {
    const invalidName = profileNameProblem(input.name)
    if (invalidName) return invalidName
  } else {
    if (!input.handle.trim()) return 'LightChat ID 不能为空'
    if (input.handle.trim() !== input.handle || Array.from(input.handle).length > 20 ||
        /[\0\r\n]/.test(input.handle)) return '请输入有效的 LightChat ID'
  }
  if (!validCodeEmail(email)) return '邮箱地址不正确'
  if (password.length < 6 || password.length > 15) return '密码长度应为 6 至 15 位'
  if (/[^a-zA-Z0-9!@#$%^&*.]/.test(password)) return '密码仅支持字母、数字和 !@#$%^&*.'
  if ('confirm' in input && password !== input.confirm) return '两次输入的密码不一致'
  if (!/^[0-9a-f]{4}$/.test(code)) return '请输入邮件中的四位验证码'
}

export type RegistrationResult = 'created' | 'expired' | 'wrong' | 'duplicate' | 'mismatch'

export type ResetResult = 'reset' | 'expired' | 'wrong' | 'identity'

export interface ChatClient {
  resetPassword(input: PasswordReset, signal: AbortSignal): Promise<ResetResult>
  register(input: Registration, signal: AbortSignal): Promise<RegistrationResult>
  requestCode(email: string, signal: AbortSignal): Promise<'sent' | 'cooldown'>
  login(credentials: Credentials, signal: AbortSignal): Promise<Session>
}
