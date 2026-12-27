import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gateway } from './gateway'

const credentials = { email: 'user@example.invalid', password: 'example' }
const ticket = { uid: 7, error: 0, token: 'sample', ws_path: '/ws/node_a' }
const login = {
  uid: 7, name: '七号', error: 0, lightchat_id: 'demoseven',
  friend_list: [
    { uid: 8, name: '八号', remark: '甲', lightchat_id: 'demoeight' },
    { uid: 10, name: '十号', remark: '   ' },
  ],
}
const thread = { thread_id: 9, type: 'private', user1_id: 7, user2_id: 8, latest_message_id: 0 }
const page = { error: 0, uid: 7, threads: [thread], load_more: false, next_last_id: 9 }
let socket: FakeSocket
class FakeSocket {
  static CONNECTING = 0
  static OPEN = 1
  readyState = 0
  onopen?: () => void
  onmessage?: (event: {data: string}) => void
  onclose?: () => void
  onerror?: () => void
  send = vi.fn<(data: string) => void>()
  close = vi.fn()
  constructor(readonly url: URL) {
    socket = this
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  reply(id: number, body: unknown) {
    this.onmessage?.({ data: JSON.stringify({ id, body }) })
  }
  last() {
    return JSON.parse(this.send.mock.calls.at(-1)![0])
  }
}

const http = vi.fn()
function response(value: unknown) {
  return { ok: true, json: async () => value }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', http.mockReset().mockResolvedValue(response(ticket)))
  vi.stubGlobal('WebSocket', FakeSocket)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function start() {
  return gateway.login(credentials, new AbortController().signal)
}

async function connect() {
  const connecting = start()
  await vi.advanceTimersByTimeAsync(0)
  socket.open()
  socket.reply(1006, login)
  return connecting
}

describe('网关登录', () => {
  it('按同源路径升级，令牌仅用于首条鉴权消息', async () => {
    const connecting = start()
    await vi.advanceTimersByTimeAsync(0)
    expect(http).toHaveBeenCalledWith('/user_login', expect.objectContaining({
      method: 'POST', redirect: 'error',
      body: JSON.stringify({ email: credentials.email, passwd: credentials.password }),
    }))
    expect(socket.url.href).toBe('ws://' + location.host + '/ws/node_a')
    expect(socket.send).not.toHaveBeenCalled()
    socket.open()
    expect(socket.last()).toEqual({ id: 1005, body: { uid: 7, token: ticket.token } })
    socket.reply(1006, login)
    const session = await connecting
    expect(session.account).toEqual({ id: 7, name: '七号', handle: 'demoseven' })
    expect(session.contacts.map(c => c.name)).toEqual(['甲', '十号'])
    session.close()
    expect(socket.close).toHaveBeenCalledOnce()
  })

  it.each([
    { error: 1009 }, { uid: 0 }, { token: '' }, { ws_path: undefined },
    { ws_path: '//example.invalid/ws/a' }, { ws_path: '/ws/a?port=9' },
  ])('拒绝无效登录结果（用例 %#）', async override => {
    http.mockResolvedValueOnce(response({ ...ticket, ...override }))
    const mock = vi.fn()
    vi.stubGlobal('WebSocket', mock)
    await expect(start()).rejects.toThrow()
    expect(mock).not.toHaveBeenCalled()
  })

  it.each([{ error: 1010 }, { uid: 8 }, { friend_list: 'bad' }])('鉴权失败关闭连接（用例 %#）', async override => {
    const connecting = start()
    await vi.advanceTimersByTimeAsync(0)
    socket.open()
    socket.reply(1006, { ...login, ...override })
    await expect(connecting).rejects.toThrow()
    expect(socket.close).toHaveBeenCalledOnce()
  })

  it('登录被取消后不接收迟到的应答', async () => {
    const controller = new AbortController()
    const connecting = gateway.login(credentials, controller.signal)
    await vi.advanceTimersByTimeAsync(0)
    controller.abort()
    socket.reply(1006, login)
    await expect(connecting).rejects.toThrow()
    expect(socket.close).toHaveBeenCalledOnce()
  })

  it('握手超时会结束等待并关闭连接', async () => {
    const failed = expect(start()).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(15000)
    await failed
    expect(socket.close).toHaveBeenCalledOnce()
  })
})

describe('登录后的会话', () => {
  it('按游标加载全部私聊，共享并发读取并保留当前用户的备注', async () => {
    const session = await connect()
    const result = session.conversations()
    expect(session.conversations()).toBe(result)
    expect(socket.last()).toEqual({ id: 1025, body: { uid: 7, thread_id: 0 } })
    socket.reply(1019, {})
    socket.reply(1026, { ...page, load_more: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(socket.last().body.thread_id).toBe(9)
    const next = { ...thread, thread_id: 12, user1_id: 10, user2_id: 7, latest_message_id: 51 }
    socket.reply(1026, { ...page, threads: [next], next_last_id: 12 })
    expect((await result).map(t => [t.id, t.peer.name, t.hasHistory])).toEqual([
      [9, '甲', false], [12, '十号', true],
    ])
    session.close()
  })

  it('空列表允许省略 threads', async () => {
    const session = await connect()
    const result = session.conversations()
    socket.reply(1026, { error: 0, uid: 7, load_more: false })
    await expect(result).resolves.toEqual([])
    session.close()
  })

  it.each([
    { error: 1011 }, { uid: 8 }, { threads: [{ ...thread, user1_id: 10 }] },
    { load_more: true, next_last_id: 0 }, { load_more: true, threads: [] },
  ])('拒绝异常分页或不属于本账号的结果（用例 %#）', async override => {
    const session = await connect()
    const result = session.conversations()
    socket.reply(1026, { ...page, ...override })
    await expect(result).rejects.toThrow()
    session.close()
  })

  it.each(['close', 'error', 'offline', 'malformed'])('连接失效时取消列表请求（%s）', async reason => {
    const session = await connect()
    const result = session.conversations()
    if (reason === 'close') socket.onclose?.()
    if (reason === 'error') socket.onerror?.()
    if (reason === 'offline') socket.reply(1021, { uid: 7 })
    if (reason === 'malformed') socket.onmessage?.({ data: '{' })
    await expect(result).rejects.toThrow()
    expect(session.closed.aborted).toBe(reason === 'offline' || reason === 'malformed')
    expect(socket.close).toHaveBeenCalledOnce()
    session.close()
  })
})
