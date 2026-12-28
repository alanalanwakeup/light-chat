import { messageFile, validName } from './attachments'
import type { Conversation, StoredMessage } from './client'

export type Body = Record<string, unknown>
export type Entry = { message: StoredMessage, key?: string }

function validTime(time: unknown): time is string {
  return typeof time === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(time)
}

// 1026 不含完整消息。旧节点没有预览，单行异常也不影响其他会话和未读数。
export function parseThreadPreview(id: number, value: unknown): Conversation['preview'] {
  if (!id || !value || typeof value !== 'object' || Array.isArray(value)) return
  const { chat_time, text, file_name } = value as Body
  if (!validTime(chat_time)) return
  const time = chat_time.slice(11, 16)
  if (file_name !== undefined) {
    if (text === undefined && typeof file_name === 'string' && validName(file_name)) {
      return { id, time, text: '', file: { name: file_name } }
    }
    return
  }
  // 最多 384 个 UTF-8 字节，截短时另加一个省略号。
  if (typeof text === 'string' && text && new TextEncoder().encode(text).length <= 384 + 3) {
    return { id, time, text }
  }
}

function stored(id: unknown, text: unknown, time: unknown, mine: boolean, fileId?: unknown): StoredMessage | undefined {
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 ||
      typeof text !== 'string' || !validTime(time)) return
  const file = messageFile(text, fileId)
  return { id, mine, text, time: time.slice(11, 16), ...(file && { file }) }
}

export function liveEntry(row: Body, mine: boolean): Entry | undefined {
  if (row.status !== 2) return
  const message = stored(row.message_id, row.content, row.chat_time, mine, row.file_id === row.unique_id ? row.file_id : undefined)
  if (message) return { message, key: typeof row.unique_id === 'string' ? row.unique_id : undefined }
}

// 1014 和 1015 包含相同的初始消息。最后一条由通过方发出，此前的验证消息由申请人发出。
export function approvalEntries(body: Body, threadId: number, uid: number, applicant: number, approver: number): Entry[] {
  const rows = body.chat_datas
  if (rows === undefined) return []
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 2) throw new Error()
  let previous = 0
  return rows.map((row, index) => {
    const sender = index === rows.length - 1 ? approver : applicant
    if (!row || row.thread_id !== threadId || row.sender !== sender ||
        row.status !== 2 || row.unique_id !== '') throw new Error()
    const message = stored(row.msg_id, row.msg_content, row.chat_time, sender === uid)
    if (!message || !message.text || message.id <= previous) throw new Error()
    previous = message.id
    return { message }
  })
}

// 整页通过校验后才推进历史游标。实时推送和发送确认都不能替代历史分页。
export function historyPage(body: Body, thread: Conversation, uid: number, cursor: number) {
  const rows = body.chat_datas === undefined ? [] : body.chat_datas
  if (body.error !== 0 || body.thread_id !== thread.id || !Array.isArray(rows) ||
      typeof body.load_more !== 'boolean') throw new Error()

  let last = cursor
  const entries: Entry[] = []
  for (const row of rows) {
    if (!row || row.thread_id !== thread.id ||
        (row.sender !== uid && row.sender !== thread.peer.id)) throw new Error()
    const message = stored(row.msg_id, row.msg_content, row.chat_time, row.sender === uid, row.file_id)
    if (!message || message.id <= cursor) throw new Error()
    // 历史的 unique_id 固定为 0，只有发送方可能带有 client_id。
    const key = typeof row.client_id === 'string' ? row.client_id : undefined
    entries.push({ message, key })
    last = Math.max(last, message.id)
  }
  if (body.last_message_id !== last || (body.load_more && last === cursor) ||
      (!body.load_more && last < (thread.latestId ?? 0))) throw new Error()
  return { entries, last, more: body.load_more }
}
