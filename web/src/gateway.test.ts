import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gateway } from './gateway'
import { SessionReplaced } from './client'
import { fileContent, messageFile } from './attachments'
import { historyPage } from './history'

const credentials = { email: 'user@example.invalid', password: 'example' }
const ticket = { uid: 7, error: 0, token: 'sample', ws_path: '/ws/node_a' }
const login = {
  uid: 7, name: '七号', error: 0, lightchat_id: 'demoseven',
  friend_list: [
    { uid: 8, name: '八号', remark: '甲', lightchat_id: 'demoeight', sex: 2 },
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

async function connect(info: typeof login & Record<string, unknown> = login) {
  const connecting = start()
  await vi.advanceTimersByTimeAsync(0)
  socket.open()
  socket.reply(1006, info)
  return connecting
}

describe('邮箱验证码请求', () => {
  const email = 'test+1@example.invalid'

  it('保留旧路由，只提交邮箱，识别成功及冷却', async () => {
    for (const error of [0, 3]) {
      http.mockResolvedValueOnce(response({ error, email }))
      const signal = new AbortController().signal
      expect(await gateway.requestCode(' ' + email + ' ', signal)).toBe(error ? 'cooldown' : 'sent')
      expect(http).toHaveBeenLastCalledWith('/get_varifycode', expect.objectContaining({
        method: 'POST', redirect: 'error', body: JSON.stringify({ email }),
      }))
    }
    expect(vi.getTimerCount()).toBe(0)
  })

  it('拦截无效地址，拒绝投递失败、错误邮箱和泄漏验证码的应答', async () => {
    const signal = new AbortController().signal
    for (const bad of ['a@x.y\\nBcc:b@b.c', 'a@x.', 'a@-b.c', 'a,b@x.c', 'a@' + 'b'.repeat(64) + '.c']) {
      await expect(gateway.requestCode(bad, signal)).rejects.toThrow()
    }
    expect(http).not.toHaveBeenCalled()
    for (const data of [{ error: 1, email }, { error: 2, email }, { error: 1002 }, { error: 0 },
        { error: 0, email: 'other@example.invalid' }, { error: 0, email, code: 'abcd' }]) {
      http.mockResolvedValueOnce(response(data))
      await expect(gateway.requestCode(email, signal)).rejects.toThrow()
    }
  })

  it('超时中断 HTTP，不重发', async () => {
    http.mockImplementationOnce((_, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error()))
    }))
    const rejected = expect(gateway.requestCode(email, new AbortController().signal)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(15000)
    await rejected
    expect(http).toHaveBeenCalledOnce()
  })
})

describe('重置密码接口', () => {
  const input = { ...credentials, handle: '00000008', code: '0a3f' }
  const signal = new AbortController().signal
  const reply = { email: input.email, lightchat_id: input.handle, error: 0 }

  it('user 为完整 ID，只提交重置需要的四个字段', async () => {
    http.mockResolvedValueOnce(response(reply))
    expect(await gateway.resetPassword(input, signal)).toBe('reset')
    expect(http).toHaveBeenCalledWith('/reset_pwd', expect.objectContaining({
      method: 'POST', body: JSON.stringify({
        user: input.handle, email: input.email, passwd: input.password, varifycode: input.code,
      }),
    }))
  })

  it('阻止无效请求并区分错误、过期和身份不符', async () => {
    for (const bad of [{ handle: '' }, { handle: 'x\0x' }, { code: '123' }, { password: 'a'.repeat(16) }]) {
      await expect(gateway.resetPassword({ ...input, ...bad }, signal)).rejects.toThrow()
    }
    expect(http).not.toHaveBeenCalled()
    for (const [error, expected] of [[1003, 'expired'], [1004, 'wrong'], [1007, 'identity']]) {
      http.mockResolvedValueOnce(response({ error }))
      expect(await gateway.resetPassword(input, signal)).toBe(expected)
    }
  })

  it('拒绝身份不一致、泄漏口令或验证码及写库失败的应答', async () => {
    for (const body of [{ ...reply, lightchat_id: '8' }, { ...reply, email: 'wrong@example.invalid' },
        { ...reply, passwd: input.password }, { ...reply, varifycode: input.code },
        { error: 1007, email: input.email }, { error: 1008 }, { error: 1012 }]) {
      http.mockResolvedValueOnce(response(body))
      await expect(gateway.resetPassword(input, signal)).rejects.toThrow()
    }
  })
})

describe('注册接口', () => {
  const input = { ...credentials, confirm: credentials.password, name: '晨光', code: '0a3f' }
  const signal = new AbortController().signal
  const reply = { uid: 1111, email: input.email, name: input.name, lightchat_id: 'sunny007', error: 0 }

  it('只发旧版七个注册字段，随机选用内置头像，成功无需登录票据', async () => {
    http.mockImplementationOnce(async (url, init) => {
      expect(url).toBe('/user_register')
      expect(init.method).toBe('POST')
      const body = JSON.parse(init.body)
      expect(body).toEqual({ name: input.name, email: input.email, passwd: input.password,
        confirm: input.confirm, varifycode: input.code, sex: 0, icon: expect.stringMatching(/^:\/res\/head_[1-5]\.jpg$/) })
      return response({ ...reply, icon: body.icon })
    })
    expect(await gateway.register(input, signal)).toBe('created')
    expect(http).toHaveBeenCalledOnce()
  })

  it('无效输入不发出，区分验证码、邮箱与口令错误', async () => {
    await expect(gateway.register({ ...input, code: '0A3F' }, signal)).rejects.toThrow()
    expect(http).not.toHaveBeenCalled()
    for (const [error, expected] of [[1003, 'expired'], [1004, 'wrong'], [1005, 'duplicate'], [1006, 'mismatch']]) {
      http.mockResolvedValueOnce(response({ error }))
      expect(await gateway.register(input, signal)).toBe(expected)
    }
  })

  it('拒绝身份不匹配、泄漏敏感字段及未知错误的响应', async () => {
    for (const extra of [{ uid: 0 }, { lightchat_id: 'bad' }, { email: 'other@example.invalid' },
        { icon: 'unknown' }, { name: '其他人' }, { varifycode: input.code }, { passwd: input.password }, { error: 1012 }]) {
      http.mockImplementationOnce(async (_, init) => response({ ...reply, icon: JSON.parse(init.body).icon, ...extra }))
      await expect(gateway.register(input, signal)).rejects.toThrow()
    }
  })

  it('映射旧版内置头像，未识别的路径沿用默认头像', async () => {
    const peer = { ...login.friend_list[0], icon: 'https://example.invalid/profile' }
    const session = await connect({ ...login, icon: ':/res/head_2.jpg', friend_list: [peer] })
    expect(session.account.portrait).toBe(1)
    expect(session.contacts[0].portrait).toBeUndefined()
    session.close()
  })
})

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
    expect(session.account).toEqual({ id: 7, name: '七号', handle: 'demoseven', sex: 0 })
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

  it('等待鉴权应答时也能区分本人的下线通知和一般登录失败', async () => {
    const pending = start()
    await flush()
    socket.open()
    socket.reply(1021, { uid: 7, error: 0 })
    await expect(pending).rejects.toBeInstanceOf(SessionReplaced)
    expect(socket.close).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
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

  it('会话分页带回文字和文件预览，不合并到历史或自动请求已读', async () => {
    const session = await connect()
    const result = session.conversations()
    const chat_time = '2000-01-01 09:20:00'
    socket.reply(1026, { ...page, load_more: true, threads: [{ ...thread, latest_message_id: 42,
      preview: { text: '好 🌙', chat_time } }] })
    await vi.advanceTimersByTimeAsync(0)
    socket.reply(1026, { ...page, threads: [{ ...thread, thread_id: 12, user2_id: 10,
      latest_message_id: 43, unread_count: 1, preview: { file_name: '记录.bin', chat_time } }] })
    expect((await result).map(t => [t.preview, t.unread, t.messages])).toEqual([
      [{ id: 42, text: '好 🌙', time: '09:20' }, 0, []],
      [{ id: 43, file: { name: '记录.bin' }, text: '', time: '09:20' }, 1, []],
    ])
    expect(socket.last()).toEqual({ id: 1025, body: { uid: 7, thread_id: 9 } })
    session.close()
  })

  it('旧节点、空会话或预览不合法时保留列表和原来的占位', async () => {
    const session = await connect()
    const result = session.conversations()
    const chat_time = '2000-01-01 09:20:00'
    const previews = [{ text: '旧值', chat_time }, undefined, null, { text: 1, chat_time },
      { text: '时间无效', chat_time: '09:20' }, { chat_time, file_name: '../x' },
      { text: '文字', chat_time, file_name: 'x' }, { text: '长'.repeat(130), chat_time }]
    socket.reply(1026, { ...page, threads: previews.map((preview, i) => ({
      ...thread, thread_id: 9 + i, user2_id: 8 + i, latest_message_id: i, preview,
    })) })
    expect((await result).map(t => t.preview)).toEqual(previews.map(() => undefined))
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

const row = {
  message_id: 41, unique_id: 'm1', content: '好', status: 2, chat_time: '2000-01-01 09:20:00',
}
const push = { error: 0, thread_id: 9, fromuid: 8, touid: 7, chat_datas: [row] }
function ack(request: ReturnType<FakeSocket['last']>, id = 41) {
  const { thread_id, fromuid, touid, text_array } = request.body
  return { error: 0, thread_id, fromuid, touid, chat_datas: [{ ...row, ...text_array[0], message_id: id }] }
}

async function ready(info: typeof login & Record<string, unknown> = login) {
  const session = await connect(info)
  const loading = session.conversations()
  socket.reply(1026, page)
  await loading
  const messages = async () => (await session.conversations())[0].messages
  return { session, chat: session.messaging!, messages }
}

describe('文件消息', () => {
  const file = { id: '11111111-2222-4333-8444-555555555555', name: '记录.bin', size: 16387 }
  const content = '{"file_id":"11111111-2222-4333-8444-555555555555","file_name":"记录.bin","file_size":16387,"msg_type":"file"}'
  const entry = { ...row, content, unique_id: file.id, file_id: file.id }

  it('Qt 文件描述只在编号和元数据有效时显示为附件', () => {
    expect(fileContent(file)).toBe(content)
    expect(messageFile(content, file.id)).toEqual(file)
    for (const bad of [{ file_id: 'other' }, { file_name: '../x' }, { file_name: 1 }, { file_size: 0 },
      { file_size: 1.5 }, { file_size: 104857601 }, { msg_type: 'image' }, { url: 'x' }]) {
      expect(messageFile(JSON.stringify({ ...JSON.parse(content), ...bad }), file.id)).toBeUndefined()
    }
    expect(messageFile(content, undefined)).toBeUndefined()
    expect(messageFile('{', file.id)).toBeUndefined()
  })

  it('一次提交的文字和多个附件按顺序独立确认，错误应答只影响对应的文件', async () => {
    const { session, chat, messages } = await ready()
    const picture = { id: '21111111-2222-4333-8444-555555555555', name: '湖面.png', size: 1 }
    expect(chat.send(9, '先看', [file, file])).toBe(false)
    expect(chat.send(9, '先看', [file, { ...picture, size: 0 }])).toBe(false)
    expect(chat.send(9, '先看', [file, picture])).toBe(true)
    const [first, second, third] = socket.send.mock.calls.slice(-3).map(([frame]) => JSON.parse(frame))
    expect(second).toEqual({ id: 1017, body: { fromuid: 7, touid: 8, thread_id: 9,
      text_array: [{ unique_id: file.id, content }] } })
    expect((await messages()).map(m => m.file ?? m.text)).toEqual(['先看', file, picture])
    socket.reply(1018, { ...ack(third, 43), chat_datas: [{ ...ack(third, 43).chat_datas[0], file_id: picture.id }] })
    socket.reply(1018, { error: 1013, fromuid: 7, touid: 8, thread_id: 9, unique_id: file.id })
    socket.reply(1018, ack(first))
    expect(await messages()).toMatchObject([{ id: 41 }, { state: 'failed', file }, { id: 43, file: picture }])
    chat.retry(9, file.id)
    expect(socket.last()).toEqual(second)
    const reply = { ...ack(second, 42), chat_datas: [{ ...entry, message_id: 42 }] }
    socket.reply(1018, reply)
    socket.reply(1018, reply)
    await vi.advanceTimersByTimeAsync(15001)
    expect(await messages()).toMatchObject([{ id: 41 }, { id: 42, file }, { id: 43, file: picture }])
    session.close()
  })

  it('文件单独发送，超时后按原编号重试，错误编号的应答不能确认', async () => {
    const { session, chat, messages } = await ready()
    expect(chat.send(9, '', [file])).toBe(true)
    const request = socket.last()
    socket.reply(1018, ack(request))
    await vi.advanceTimersByTimeAsync(15001)
    expect(await messages()).toMatchObject([{ state: 'timeout', file }])
    chat.retry(9, file.id)
    expect(socket.last()).toEqual(request)
    socket.reply(1018, { ...ack(request), chat_datas: [entry] })
    expect(await messages()).toMatchObject([{ id: 41, file }])
    session.close()
  })

  it('重复推送与历史都只识别有文件标记的消息，普通 JSON 保留原文', async () => {
    const { session, messages } = await ready()
    socket.reply(1019, { ...push, chat_datas: [entry, entry, { ...row, content, message_id: 42 }] })
    const live = await messages()
    expect(live).toHaveLength(2)
    expect(live[0].file).toEqual(file)
    expect(live[1].file).toBeUndefined()
    expect(live[1].text).toBe(content)
    const page = historyPage({ ...history([41, 42]), chat_datas: [
      { ...historyRow(41), file_id: file.id, msg_content: content }, { ...historyRow(42), msg_content: content },
    ] }, (await session.conversations())[0], 7, 0)
    expect(page.entries.map(item => item.message)).toEqual(live)
    session.close()
  })
})

describe('实时私聊', () => {
  it('先缓存分页中的推送，核实会话和收发双方后才展示，批内和跨批按消息 ID 去重', async () => {
    const session = await connect()
    const result = session.conversations()
    socket.reply(1019, { ...push, fromuid: 10, chat_datas: [{ ...row, message_id: 39 }] })
    socket.reply(1019, push)
    socket.reply(1026, page)
    const items = await result
    expect(items[0].messages).toEqual([{ id: 41, mine: false, text: '好', time: '09:20' }])
    const observe = vi.fn()
    const unsubscribe = session.messaging!.subscribe(observe)
    const second = { ...row, message_id: 42, unique_id: 'm2' }
    socket.reply(1019, { ...push, chat_datas: [row, second, second] })
    socket.reply(1019, { ...push, chat_datas: [{ ...row, chat_time: '2000-01-01 09:21:00' }] })
    expect(observe).toHaveBeenCalledTimes(2)
    expect((await session.conversations())[0].messages.map(m => m.id)).toEqual([41, 42])
    expect(items[0].messages).toHaveLength(1)
    unsubscribe()
    socket.reply(1019, { ...push, chat_datas: [{ ...row, message_id: 43 }] })
    expect(observe).toHaveBeenCalledTimes(2)
    session.close()
  })

  it('两条相同文本独立发送，推送和逆序 ACK 不会串入其他气泡', async () => {
    const { chat, messages, session } = await ready()
    const text = ' 好🌙\n第二行 '
    expect(chat.send(9, text)).toBe(true)
    const first = socket.last()
    expect(first).toEqual({ id: 1017, body: {
      thread_id: 9, fromuid: 7, touid: 8,
      text_array: [{ unique_id: expect.stringMatching(/^[a-f0-9]{32}$/), content: text }],
    } })
    chat.send(9, text)
    const second = socket.last()
    expect(second).not.toEqual(first)
    socket.reply(1019, { ...push, chat_datas: [{ ...row, message_id: 43 }] })
    socket.reply(1018, ack(second, 42))
    expect(await messages()).toMatchObject([{ state: 'sending' }, { id: 42 }, { id: 43 }])
    socket.reply(1018, ack(first))
    await vi.advanceTimersByTimeAsync(20000)
    socket.reply(1024, { error: 0 })
    await vi.advanceTimersByTimeAsync(10000)
    expect(await messages()).toEqual([
      { id: 41, mine: true, text, time: '09:20' }, { id: 42, mine: true, text, time: '09:20' },
      { id: 43, mine: false, text: '好', time: '09:20' },
    ])
    session.close()
  })

  it('超时只影响原消息，迟到的 ACK 会撤销重试入口', async () => {
    const { chat, messages, session } = await ready()
    chat.send(9, '好')
    const first = socket.last()
    const key = first.body.text_array[0].unique_id
    await vi.advanceTimersByTimeAsync(14999)
    chat.send(9, '另一条')
    socket.reply(1018, { error: 1017 })
    expect(await messages()).toMatchObject([{ state: 'sending' }, { state: 'sending' }])
    await vi.advanceTimersByTimeAsync(1)
    expect(await messages()).toMatchObject([{ state: 'timeout' }, { state: 'sending' }])
    socket.reply(1018, ack(first))
    chat.retry(9, key)
    expect(socket.send).toHaveBeenCalledTimes(4)
    expect(await messages()).toMatchObject([{ id: 41 }, { state: 'sending' }])
    expect(session.closed.aborted).toBe(false)
    session.close()
  })

  it('重试原地复用标识和正文，重试后收到两份 ACK 也只保留一条', async () => {
    const { chat, messages, session } = await ready()
    chat.send(9, '好')
    const first = socket.last()
    const key = first.body.text_array[0].unique_id
    chat.retry(9, key)
    await vi.advanceTimersByTimeAsync(15000)
    chat.retry(12, key)
    chat.retry(9, key)
    chat.retry(9, key)
    expect(socket.send).toHaveBeenCalledTimes(4)
    expect(socket.last()).toEqual(first)
    expect(await messages()).toMatchObject([{ id: key, state: 'sending' }])
    socket.reply(1018, ack(first))
    socket.reply(1018, ack(first))
    await vi.advanceTimersByTimeAsync(5000)
    socket.reply(1024, { error: 0 })
    await vi.advanceTimersByTimeAsync(10000)
    expect(await messages()).toEqual([{ id: 41, mine: true, text: '好', time: '09:20' }])
    expect(vi.getTimerCount()).toBe(1) // 仅剩心跳
    session.close()
  })

  it('过滤成员、会话、正文和标识不匹配的应答以及异常推送', async () => {
    const { chat, messages, session } = await ready()
    chat.send(9, '好')
    const reply = ack(socket.last())
    for (const fields of [
      { thread_id: 10 }, { fromuid: 10 }, { touid: 10 }, { error: 1017 }, { chat_datas: {} },
      { chat_datas: [null, { ...row, message_id: -1 }, { ...row, chat_time: 1 }, { ...row, status: 0 }] },
    ]) {
      socket.reply(1018, { ...reply, ...fields })
      socket.reply(1019, { ...push, ...fields })
    }
    socket.reply(1018, { ...reply, chat_datas: [row, { ...reply.chat_datas[0], content: '其他' }] })
    expect(await messages()).toMatchObject([{ state: 'sending' }])
    socket.reply(1018, reply)
    expect(await messages()).toMatchObject([{ id: 41 }])
    session.close()
  })

  it('发送异常可以原文重试，连接关闭后取消定时器和订阅', async () => {
    const { chat, messages, session } = await ready()
    const observe = vi.fn()
    chat.subscribe(observe)
    socket.send.mockImplementationOnce(() => { throw new Error() })
    chat.send(9, '好')
    const first = socket.last()
    const key = first.body.text_array[0].unique_id
    expect(await messages()).toMatchObject([{ state: 'failed' }])
    chat.retry(9, key)
    expect(socket.last()).toEqual(first)
    expect(await messages()).toMatchObject([{ state: 'sending' }])
    session.close()
    expect(vi.getTimerCount()).toBe(0)
    chat.retry(9, key)
    expect(chat.send(9, '其他')).toBe(false)
    socket.reply(1018, ack(first))
    await vi.advanceTimersByTimeAsync(16000)
    expect(observe).toHaveBeenCalledTimes(3)
    expect(socket.send).toHaveBeenCalledTimes(4)
  })

  it('拒绝未知会话、空白、损坏的字符和超限文本，保留边界内的多字节文本', async () => {
    const { chat, session } = await ready()
    expect(chat.send(10, '好')).toBe(false)
    for (const text of [' \n\t', '\0好', '好\uD800', '好'.repeat(5001)]) {
      expect(chat.send(9, text)).toBe(false)
    }
    expect(socket.send).toHaveBeenCalledTimes(2)
    expect(chat.send(9, '🌙'.repeat(2500))).toBe(true)
    expect(socket.last().body.text_array[0].content).toBe('🌙'.repeat(2500))
    session.close()
  })
})

function historyRow(id: number, sender = 8) {
  return { msg_id: id, sender, thread_id: 9, unique_id: 0, status: 2,
    msg_content: row.content, chat_time: row.chat_time }
}

function history(ids: number[], more = false) {
  return { error: 0, thread_id: 9, chat_datas: ids.map(id => historyRow(id)),
    last_message_id: Math.max(...ids), load_more: more }
}

async function flush() {
  await vi.advanceTimersByTimeAsync(0)
}

describe('新的朋友', () => {
  const eight = { uid: 8, name: '八号', desc: '已通过', status: 1, sex: 2, lightchat_id: 'demoeight' }
  const other = { uid: 11, name: '十一号', desc: '第一次', status: 0, lightchat_id: 'demoeleven' }
  const push = { error: 0, applyuid: 11, desc: '第二次', name: '十一号', lightchat_id: 'demoeleven' }
  const more = { ...login, apply_list: [eight], apply_cursor: '9007199254740993', apply_more: true }
  const last = { uid: 7, error: 0, apply_list: [other], apply_cursor: '9007199254740994', apply_more: false }

  const initial = [
    { ...historyRow(41, 11), thread_id: 12, unique_id: '', msg_content: '最新' },
    { ...historyRow(42, 7), thread_id: 12, unique_id: '', msg_content: 'We are friends now!' },
  ]
  const approval = { error: 0, uid: 11, name: '十一号', lightchat_id: 'demoeleven', sex: 1, remark: '球友',
    thread_id: 12, chat_datas: initial }
  const loaded = { error: 0, thread_id: 12, load_more: false, last_message_id: 42,
    chat_datas: initial.map(m => ({ ...m, unique_id: 0 })) }

  it('只在审批应答后加入联系人并移除对应提示，自动建聊并合并历史，迟到的通知不覆盖结果', async () => {
    const { session } = await ready()
    socket.reply(1011, { ...push, applyuid: 12, name: '十二号' })
    socket.reply(1011, push)
    const result = session.approveFriend!(11, '　球友 ')
    expect(socket.last()).toEqual({ id: 1013, body: { fromuid: 7, touid: 11, remark: '球友' } })
    await expect(session.approveFriend!(11, '重复')).rejects.toThrow()
    expect(session.contacts).toHaveLength(2)
    expect(session.friendNotices!.current()?.sender.id).toBe(11)
    socket.reply(1011, { ...push, desc: '最新' })
    socket.reply(1014, approval)
    await result
    socket.reply(1011, push)
    expect(session.contacts.at(-1)).toEqual({ id: 11, name: '球友', publicName: '十一号',
      sex: 1, remark: '球友', handle: 'demoeleven', relation: 'active' })
    expect(session.friendNotices!.current()?.sender.id).toBe(12)
    expect(session.applications!.current().entries.map(item => [item.message, item.added]))
      .toEqual([['第二次', false], ['最新', true]])
    expect(await session.conversations()).toMatchObject([{ id: 9 }, {
      id: 12, peer: { id: 11, name: '球友' }, unread: 1, latestId: 42, sync: 'loading',
      messages: [{ id: 41, text: '最新', mine: false }, { id: 42, text: 'We are friends now!', mine: true }],
    }])
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 12, message_id: 0 } })
    socket.reply(1030, loaded)
    await flush()
    expect((await session.conversations())[1]).toMatchObject({
      sync: 'ready', unread: 1, messages: [{ id: 41 }, { id: 42 }],
    })
    await expect(session.approveFriend!(11, '重复')).rejects.toThrow()
    expect(socket.send).toHaveBeenCalledTimes(4)
    session.close()
  })

  it('仅有已处理的申请历史且本方没有联系人时，仍可收到新的在线申请', async () => {
    const session = await connect({ ...login, apply_list: [{ ...other, status: 1 }] })
    socket.reply(1011, push)
    expect(session.friendNotices!.current()?.sender.id).toBe(11)
    expect(session.applications!.current().entries[0]).toMatchObject({ added: false, message: '第二次' })
    session.close()
  })

  it('单向好友恢复时复用联系人和原私聊', async () => {
    const info = { ...login, friend_list: [{ ...login.friend_list[0], relation_active: false }],
      apply_list: [{ ...eight, status: 0 }] }
    const { session, chat } = await ready(info)
    chat.view(9)
    socket.reply(1030, history([40]))
    await flush()
    chat.view()
    const reply = session.approveFriend!(8, '新备注')
    socket.reply(1014, { ...eight, error: 0, remark: '新备注', thread_id: 9,
      chat_datas: [{ ...initial[1], thread_id: 9 }] })
    await reply
    expect(session.contacts).toHaveLength(1)
    expect(session.contacts[0]).toMatchObject({ name: '新备注', relation: 'active', publicName: '八号' })
    const items = await session.conversations()
    expect(items).toHaveLength(1)
    expect(items[0].peer).toBe(session.contacts[0])
    expect(items[0]).toMatchObject({ unread: 1, messages: [{ id: 40 }, { id: 42 }] })
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 9, message_id: 40 } })
    socket.reply(1030, { ...history([42]), chat_datas: [{ ...initial[1], thread_id: 9, unique_id: 0 }] })
    await flush()
    expect((await session.conversations())[0]).toMatchObject({ unread: 1, messages: [{ id: 40 }, { id: 42 }] })
    session.close()
  })

  it('恢复本地缺失的私聊时跳过已读计数，补齐多页历史，保留其他会话的选择和推送', async () => {
    const { session, chat } = await ready()
    socket.reply(1011, push)
    const result = session.approveFriend!(11, '球友')
    socket.reply(1014, { ...approval, chat_datas: undefined, last_read_message_id: 38 })
    await result
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 12, message_id: 0 } })
    chat.view(9)
    socket.reply(1019, { error: 0, thread_id: 12, fromuid: 11, touid: 7,
      chat_datas: [{ ...row, message_id: 43 }] })
    socket.reply(1030, { ...loaded, load_more: true, last_message_id: 39,
      chat_datas: [38, 39].map(msg_id => ({ ...loaded.chat_datas[0], msg_id })) })
    await flush()
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 9, message_id: 0 } })
    socket.reply(1030, history([40]))
    await flush()
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 12, message_id: 39 } })
    socket.reply(1030, { ...loaded, last_message_id: 43,
      chat_datas: [...loaded.chat_datas, { ...loaded.chat_datas[0], msg_id: 43 }] })
    await flush()
    expect(await session.conversations()).toMatchObject([
      { id: 9, unread: 1, sync: 'ready' },
      { id: 12, latestId: 43, unread: 3, sync: 'ready',
        messages: [{ id: 38 }, { id: 39 }, { id: 41 }, { id: 42 }, { id: 43 }] },
    ])
    chat.markRead(12, 43)
    expect(socket.last().id).toBe(1029)
    session.close()
  })

  it('后台历史失败保留已通过状态和初始消息，打开会话时重试', async () => {
    const { session, chat } = await ready()
    socket.reply(1011, push)
    const result = session.approveFriend!(11, '球友')
    socket.reply(1014, approval)
    await result
    socket.reply(1030, { error: 1013, thread_id: 12 })
    await flush()
    expect(session.applications!.current().entries[0].added).toBe(true)
    expect((await session.conversations())[1]).toMatchObject({ sync: 'error', messages: [{ id: 41 }, { id: 42 }] })
    chat.view(12)
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 12, message_id: 0 } })
    socket.reply(1030, loaded)
    await flush()
    expect((await session.conversations())[1]).toMatchObject({ sync: 'ready', unread: 1 })
    session.close()
  })

  it('拒绝无待处理申请、非法备注及已处理的记录，公开名字为空时不拿 ID 当备注', async () => {
    const session = await connect({ ...login, apply_list: [eight, { ...other, name: ' ' }] })
    expect(session.applications!.current().entries[1].sender.publicName).toBe('')
    for (const id of [7, 8, 10, 999]) await expect(session.approveFriend!(id, '同学')).rejects.toThrow()
    for (const value of [' ', 'a\nb', 'a\0b', '好'.repeat(85) + 'a']) {
      await expect(session.approveFriend!(11, value)).rejects.toThrow()
    }
    expect(socket.send).toHaveBeenCalledOnce()
    session.close()
  })

  it.each([{ error: 1014 }, { error: 1017 }, { uid: 12 }, { remark: '其他' },
    { lightchat_id: null }, { name: null }, { thread_id: 0 }, { thread_id: undefined },
    { thread_id: 9, chat_datas: undefined }, { last_read_message_id: -1 },
    { chat_datas: [{ ...initial[1], sender: 8 }] }, { chat_datas: [{ ...initial[1], thread_id: 9 }] },
    { chat_datas: [initial[1], initial[0]] }])('失败或应答不匹配时保留申请，允许重试（用例 %#）', async invalid => {
    const { session } = await ready()
    socket.reply(1011, push)
    const response = session.approveFriend!(11, '球友')
    socket.reply(1014, { ...approval, ...invalid })
    await expect(response).rejects.toThrow()
    expect(session.contacts).toHaveLength(2)
    expect(session.applications!.current().entries[0].added).toBe(false)
    expect(session.friendNotices!.current()?.sender.id).toBe(11)
    const retry = session.approveFriend!(11, '球友')
    socket.reply(1014, approval)
    await retry
    expect(session.applications!.current().entries[0].added).toBe(true)
    expect(session.friendNotices!.current()).toBeUndefined()
    session.close()
  })

  it('会话列表尚未就绪时不发审批，避免成功后无法绑定私聊', async () => {
    const session = await connect({ ...login, apply_list: [other] })
    const result = session.approveFriend!(11, '球友')
    const sent = socket.last().id
    session.close()
    await expect(result).rejects.toThrow()
    expect(sent).toBe(1005)
  })

  it('审批时断网不自动重放，迟到的旧连接应答不更改新会话资料', async () => {
    const { session } = await ready({ ...login, apply_list: [other] })
    const old = socket.onmessage!
    const result = session.approveFriend!(11, '球友')
    socket.onclose?.()
    await expect(result).rejects.toThrow()
    await expect(session.approveFriend!(11, '球友')).rejects.toThrow()
    await reconnect()
    socket.reply(1026, page)
    await flush()
    old({ data: JSON.stringify({ id: 1014, body: approval }) })
    expect(socket.send).toHaveBeenCalledTimes(2)
    expect(session.contacts).toHaveLength(2)
    expect(session.applications!.current().entries).toHaveLength(0)
    session.close()
  })

  it('兼容省略列表和只带登录快照的应答，同一人只保留最后的状态，忽略私人字段', async () => {
    const empty = await connect()
    expect(empty.applications!.current()).toEqual({ state: 'ready', entries: [] })
    empty.close()
    const session = await connect({ ...login, apply_list: [eight, { ...other, status: 1 },
      { ...other, request_remark: '私有', remark: '私有' }] })
    const result = session.applications!.current()
    expect(result.entries.map(item => [item.sender.id, item.added])).toEqual([[8, true], [11, false]])
    expect(JSON.stringify(result)).not.toContain('私有')
    expect(socket.send).toHaveBeenCalledOnce()
    session.close()
  })

  it('分页期间的推送先显示，不被迟到的旧记录覆盖，关闭提示不删除申请', async () => {
    const session = await connect(more)
    const list = session.applications!
    expect(list.current().state).toBe('loading')
    expect(socket.last()).toEqual({ id: 1047, body: { uid: 7, apply_cursor: more.apply_cursor } })
    socket.reply(1011, push)
    expect(list.current().entries.find(item => item.sender.id === 11)?.message).toBe('第二次')
    socket.reply(1048, last)
    await flush()
    expect(list.current().state).toBe('ready')
    expect(list.current().entries.map(item => item.message)).toEqual(['已通过', '第二次'])
    session.friendNotices!.dismiss()
    socket.reply(1011, { ...push, desc: '第三次' })
    expect(list.current().entries.map(item => item.message)).toEqual(['已通过', '第三次'])
    session.close()
    expect(list.current().entries).toHaveLength(0)
  })

  it('登录帧空间不足从零开始，多页记录与其他请求交错时保持顺序', async () => {
    const first = { ...login, apply_more: true, apply_cursor: '0' }
    const session = await connect(first)
    expect(socket.last()).toEqual({ id: 1047, body: { uid: 7, apply_cursor: '0' } })
    const threads = session.conversations()
    socket.reply(1048, more)
    await flush()
    expect(socket.last().id).toBe(1025)
    socket.reply(1026, page)
    await threads
    await flush()
    expect(socket.last().body.apply_cursor).toBe(more.apply_cursor)
    socket.reply(1048, last)
    await flush()
    expect(session.applications!.current().entries).toHaveLength(2)
    session.close()
  })

  it.each([{ error: 1013 }, { uid: 9 }, { apply_cursor: more.apply_cursor, apply_more: true },
    { apply_cursor: '12a' }, { apply_cursor: '9223372036854775808' },
    { apply_list: [], apply_more: true }, { apply_list: [{ ...other, uid: 7 }] }])(
    '拒绝异常页且可从零手动重试，不影响私聊（用例 %#）', async fields => {
      const session = await connect(more)
      socket.reply(1048, { ...last, ...fields })
      await flush()
      expect(session.applications!.current().state).toBe('error')
      expect(socket.close).not.toHaveBeenCalled()
      session.applications!.retry()
      session.applications!.retry()
      await flush()
      expect(socket.last()).toEqual({ id: 1047, body: { uid: 7, apply_cursor: '0' } })
      socket.reply(1048, last)
      await flush()
      expect(session.applications!.current().state).toBe('ready')
      expect(session.applications!.current().entries[0].sender.id).toBe(11)
      session.close()
    })

  it('重连后用新登录快照恢复离线申请，旧连接不能补入迟到的页', async () => {
    const session = await connect(more)
    socket.reply(1011, push)
    expect(session.friendNotices!.current()?.message).toBe('第二次')
    const old = socket.onmessage!
    socket.onclose?.()
    await vi.advanceTimersByTimeAsync(1000)
    socket.open()
    socket.reply(1006, { ...login, apply_list: [{ ...other, desc: '离线申请' }] })
    await flush()
    socket.reply(1026, page)
    await flush()
    old({ data: JSON.stringify({ id: 1048, body: last }) })
    expect(session.applications!.current().entries.map(item => item.message)).toEqual(['离线申请'])
    expect(session.friendNotices!.current()).toBeUndefined()
    session.close()
  })

  it('登录时查库失败不伪装成空列表', async () => {
    const info = { ...login, apply_error: 1013 }
    const session = await connect(info)
    expect(session.applications!.current().state).toBe('error')
    session.close()
  })
})

describe('在线好友申请通知', () => {
  const notice = { error: 0, applyuid: 11, name: '十一号', lightchat_id: '00000008', desc: '你好 🌙', icon: '', sex: 0 }

  it('推送不占用申请应答，同一申请人更新，关闭后可见另一人', async () => {
    const { session } = await ready()
    const inbox = session.friendNotices!
    const changed = vi.fn()
    const unsubscribe = inbox.subscribe(changed)
    const sent = session.applyFriend!(13, '我是七号', '同学')
    socket.reply(1011, { ...notice, remark: '私有', request_remark: '私有' })
    expect(inbox.current()).toEqual({ sender: { id: 11, name: '十一号', handle: '00000008' }, message: '你好 🌙' })
    socket.reply(1011, { ...notice, applyuid: 12, name: '十二号', desc: '另一人' })
    socket.reply(1011, { ...notice, desc: '第二次' })
    expect(inbox.current()?.message).toBe('第二次')
    expect(changed).toHaveBeenCalledTimes(3)
    unsubscribe()
    inbox.dismiss()
    expect(inbox.current()?.sender.id).toBe(12)
    inbox.dismiss()
    expect(inbox.current()).toBeUndefined()
    expect(changed).toHaveBeenCalledTimes(3)
    socket.reply(1010, { error: 0 })
    expect(await sent).toBe('sent')
    expect(session.contacts).toHaveLength(2)
    expect(await session.conversations()).toHaveLength(1)
    session.close()
  })

  it('绑定后早于登录应答的通知等鉴权通过再显示', async () => {
    const connecting = start()
    await flush()
    socket.open()
    socket.reply(1011, notice)
    socket.reply(1006, login)
    const session = await connecting
    expect(session.friendNotices?.current()?.message).toBe('你好 🌙')
    session.close()
    expect(session.friendNotices?.current()).toBeUndefined()
  })

  it('忽略异常、本人和错投的通知，正在加载的列表仍可完成', async () => {
    const session = await connect()
    const list = session.conversations()
    for (const fields of [{ error: 1011 }, { applyuid: 7 }, { applyuid: -1 }, { applyuid: '11' },
      { applyuid: 1.2 }, { touid: 8 }, { desc: 1 }, { desc: ' ' }, { desc: 'a'.repeat(256) }]) {
      socket.reply(1011, { ...notice, ...fields })
    }
    expect(session.friendNotices!.current()).toBeUndefined()
    socket.reply(1026, page)
    expect(await list).toHaveLength(1)
    session.close()
  })

  it('重连后只接收新连接的申请，被踢下线时清空', async () => {
    const { session } = await ready()
    const old = socket.onmessage!
    socket.onclose?.()
    await reconnect()
    socket.reply(1011, notice)
    socket.reply(1026, page)
    await flush()
    old({ data: JSON.stringify({ id: 1011, body: { ...notice, desc: '旧推送' } }) })
    expect(session.friendNotices!.current()?.message).toBe('你好 🌙')
    socket.reply(1021, { uid: 7, error: 0 })
    expect(session.closed.aborted).toBe(true)
    expect(session.friendNotices!.current()).toBeUndefined()
  })
})

describe('在线通过通知', () => {
  const request = { error: 0, applyuid: 11, name: '十一号', lightchat_id: 'demoeleven', desc: '你好' }
  const notice = {
    error: 0, fromuid: 11, touid: 7, name: '十一号', lightchat_id: 'demoeleven',
    sex: 2, remark: '队友', icon: '', thread_id: 12,
    chat_datas: [
      { ...historyRow(41, 7), thread_id: 12, unique_id: '', msg_content: '我的申请' },
      { ...historyRow(42, 11), thread_id: 12, unique_id: '', msg_content: 'We are friends now!' },
    ],
  }
  const loaded = { error: 0, thread_id: 12, load_more: false, last_message_id: 42,
    chat_datas: notice.chat_datas.map(m => ({ ...m, unique_id: 0 })) }

  it('通知不占用在途应答，绑定联系人并合并历史，不凭空新增反向申请', async () => {
    const { session } = await ready()
    const sent = session.applyFriend!(11, '我的申请', '队友')
    socket.reply(1015, notice)
    socket.reply(1015, notice)
    socket.reply(1011, request)
    expect(socket.last().id).toBe(1009)
    socket.reply(1010, { error: 0 })
    await sent
    expect(session.contacts.map(p => p.name)).toEqual(['甲', '十号', '队友'])
    expect(session.applications!.current().entries).toEqual([])
    expect(session.friendNotices!.current()).toBeUndefined()
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 12, message_id: 0 } })
    socket.reply(1030, loaded)
    await flush()
    expect(await session.conversations()).toMatchObject([{ id: 9 }, {
      id: 12, peer: { id: 11, name: '队友', publicName: '十一号', sex: 2 }, unread: 1, latestId: 42,
      messages: [{ id: 41, mine: true }, { id: 42, mine: false }], sync: 'ready',
    }])
    const change = session.updateRemark!(11, '新备注')
    socket.reply(1042, { error: 0, uid: 7, friend_id: 11, remark: '新备注' })
    await change
    socket.reply(1015, notice)
    expect(session.contacts.at(-1)?.name).toBe('新备注')
    expect(socket.last().id).toBe(1041)
    session.close()
  })

  it('删除后忽略重复通过通知，原连接再次通过时从头补取旧历史', async () => {
    const { session } = await ready()
    socket.reply(1015, notice)
    socket.reply(1030, loaded)
    await flush()
    const remove = session.deleteFriend!(11)
    socket.reply(1044, { error: 0, uid: 7, friend_id: 11 })
    await remove
    socket.reply(1015, notice)
    expect(await session.conversations()).toMatchObject([{ id: 9 }])
    const again = { ...notice, remark: '新队友', last_read_message_id: 42,
      chat_datas: [{ ...notice.chat_datas[1], msg_id: 43 }] }
    socket.reply(1015, again)
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 12, message_id: 0 } })
    socket.reply(1030, { ...loaded, last_message_id: 43,
      chat_datas: [...loaded.chat_datas, { ...again.chat_datas[0], unique_id: 0 }] })
    await flush()
    expect(await session.conversations()).toMatchObject([{ id: 9 },
      { id: 12, peer: { name: '新队友' }, unread: 1, messages: [{ id: 41 }, { id: 42 }, { id: 43 }] }])
    session.close()
  })

  it('同一连接再次收到这对用户的新确认时复用私聊，迟到的旧通知不覆盖', async () => {
    const { session } = await ready()
    socket.reply(1015, notice)
    socket.reply(1030, loaded)
    await flush()
    const again = { ...notice, remark: '新队友', chat_datas: [{ ...notice.chat_datas[1], msg_id: 43 }] }
    socket.reply(1015, again)
    socket.reply(1015, notice)
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 12, message_id: 42 } })
    socket.reply(1030, { ...loaded, last_message_id: 43, chat_datas: [{ ...again.chat_datas[0], unique_id: 0 }] })
    await flush()
    expect(await session.conversations()).toMatchObject([{ id: 9 }, {
      id: 12, peer: { name: '新队友' }, unread: 2, messages: [{ id: 41 }, { id: 42 }, { id: 43 }],
    }])
    session.close()
  })

  it('双方同时通过时保留成功通知，移除对应提示并同步反向申请状态', async () => {
    const { session } = await ready()
    socket.reply(1011, { ...request, applyuid: 12 })
    socket.reply(1011, request)
    const save = session.approveFriend!(11, '同学')
    socket.reply(1015, notice)
    socket.reply(1014, { error: 1017 })
    await expect(save).rejects.toThrow()
    expect(session.contacts.at(-1)?.name).toBe('队友')
    expect(session.friendNotices!.current()?.sender.id).toBe(12)
    expect(session.applications!.current().entries.map(a => [a.sender.id, a.added])).toEqual([[12, false], [11, true]])
    session.close()
  })

  it('查询返回旧的单向关系时，不能覆盖在途收到的通过通知', async () => {
    const { session } = await ready()
    const lookup = session.searchUser!('demoeleven')
    socket.reply(1015, notice)
    socket.reply(1008, { error: 0, uid: 11, name: '十一号', lightchat_id: 'demoeleven', relation_active: false })
    expect(await lookup).toEqual({ kind: 'friend', id: 11 })
    expect(session.contacts.at(-1)).toMatchObject({ id: 11, name: '队友', relation: 'active' })
    session.close()
  })

  it('早于 1006 的通知等会话快照就绪后合并，不重复计入快照中的未读', async () => {
    const connecting = start()
    await flush()
    socket.open()
    socket.reply(1015, notice)
    socket.reply(1006, login)
    const session = await connecting
    const items = session.conversations()
    socket.reply(1026, { ...page, threads: [thread,
      { ...thread, thread_id: 12, user2_id: 11, latest_message_id: 42, unread_count: 1 }] })
    await items
    expect(socket.last().id).toBe(1029)
    socket.reply(1030, loaded)
    await flush()
    expect((await session.conversations())[1]).toMatchObject({
      unread: 1, peer: { name: '队友', relation: 'active' }, messages: [{ id: 41 }, { id: 42 }],
    })
    session.close()
  })

  it('迟到的申请续页不能把已添加的反向申请改回待处理', async () => {
    const { session } = await ready()
    socket.onclose?.()
    await vi.advanceTimersByTimeAsync(1000)
    socket.open()
    socket.reply(1006, { ...login, apply_more: true, apply_cursor: '1',
      apply_list: [{ uid: 12, status: 0, desc: '另一人' }] })
    await flush()
    expect(socket.last().id).toBe(1047)
    socket.reply(1048, { error: 0, uid: 7, apply_list: [{ uid: 13, desc: '另一人', status: 0 }],
      apply_more: true, apply_cursor: '2' })
    await flush()
    expect(socket.last().id).toBe(1025)
    socket.reply(1015, notice)
    socket.reply(1026, page)
    await flush()
    expect(socket.last().id).toBe(1047)
    socket.reply(1048, { error: 0, uid: 7, apply_list: [{ uid: 11, desc: '旧申请', status: 0 }],
      apply_more: false, apply_cursor: '3' })
    await flush()
    expect(session.applications!.current().entries.at(-1)).toMatchObject({ added: true, message: '旧申请' })
    expect(session.contacts.at(-1)?.name).toBe('队友')
    session.close()
  })

  it('旧私聊沿用游标，缺少消息数组时从历史补齐。断线前的通知不带入重连', async () => {
    const { session } = await ready()
    const old = socket.onmessage!
    socket.reply(1015, { ...notice, chat_datas: undefined, last_read_message_id: 40 })
    socket.reply(1030, { ...loaded, chat_datas: [{ ...loaded.chat_datas[1], msg_id: 40 }, ...loaded.chat_datas] })
    await flush()
    expect((await session.conversations())[1]).toMatchObject({ unread: 1, messages: [{ id: 40 }, { id: 41 }, { id: 42 }] })
    socket.onclose?.()
    await reconnect()
    socket.reply(1026, page)
    await flush()
    old({ data: JSON.stringify({ id: 1015, body: notice }) })
    expect(session.contacts).toHaveLength(2)
    expect(await session.conversations()).toHaveLength(1)
    session.close()
  })

  it('错投、资料缺失、错误消息方向和会话冲突都不能改写当前账号或中断请求', async () => {
    const { session } = await ready()
    const lookup = session.searchUser!('12')
    for (const invalid of [{ error: 1011 }, { fromuid: 7 }, { fromuid: 0 }, { touid: 11 }, { touid: undefined },
      { remark: ' ' }, { remark: 123 }, { lightchat_id: '' }, { name: null }, { thread_id: 9 },
      { thread_id: 0 }, { last_read_message_id: -1 }, { chat_datas: [notice.chat_datas[0]] }]) {
      socket.reply(1015, { ...notice, ...invalid })
    }
    socket.reply(1008, { error: 1011 })
    expect(await lookup).toEqual({ kind: 'missing' })
    expect(session.contacts).toHaveLength(2)
    expect(await session.conversations()).toHaveLength(1)
    expect(session.closed.aborted).toBe(false)
    session.close()
  })
})

describe('发送好友申请', () => {
  it('使用登录账号和原协议字段，确认后不自动建立好友或私聊', async () => {
    const { session } = await ready()
    const sent = session.applyFriend!(11, '　你好 🌙 ', ' 同桌　')
    expect(socket.last()).toEqual({ id: 1009, body: { uid: 7, touid: 11, applyname: '你好 🌙', remark: '同桌' } })
    await expect(session.applyFriend!(11, '重复', '同桌')).rejects.toThrow()
    expect(socket.send).toHaveBeenCalledTimes(3)
    socket.reply(1010, { error: 0 })
    expect(await sent).toBe('sent')
    expect(session.contacts.map(person => person.id)).toEqual([8, 10])
    expect(await session.conversations()).toHaveLength(1)
    session.close()
  })

  it('校验目标和单行字段，两个字段均按 UTF-8 字节数计长', async () => {
    const { session } = await ready()
    for (const id of [7, 0, -1, 1.2, 2147483648]) {
      await expect(session.applyFriend!(id, '你好', '同桌')).rejects.toThrow()
    }
    const limit = '好'.repeat(85)
    for (const text of ['　', 'a\nb', 'a\0b', '\uD800', limit + 'a']) {
      await expect(session.applyFriend!(11, text, '同桌')).rejects.toThrow()
      await expect(session.applyFriend!(11, '你好', text)).rejects.toThrow()
    }
    expect(socket.send).toHaveBeenCalledTimes(2)
    const pending = session.applyFriend!(11, limit, limit)
    socket.reply(1010, { error: 0 })
    expect(await pending).toBe('sent')
    session.close()
  })

  it.each([{ error: 1014 }, { error: 1011 }, {}, { error: '0' }, { error: 0, touid: 8 },
    { error: 0, uid: 9 }])('未收到匹配的成功应答可重试（用例 %#）', async reply => {
    const { session } = await ready()
    const pending = session.applyFriend!(11, '你好', '同桌')
    socket.reply(1010, reply)
    await expect(pending).rejects.toThrow()
    const retry = session.applyFriend!(11, '你好', '同桌')
    socket.reply(1010, { error: 1017 })
    expect(await retry).toBe('friends')
    session.close()
  })

  it('排在搜索之后发送，断线不会自动重放，重连可手动重试', async () => {
    const { session } = await ready()
    const search = session.searchUser!('11')
    const sent = session.applyFriend!(11, '你好', '同桌')
    expect(socket.last().id).toBe(1007)
    socket.reply(1008, { error: 0, uid: 11, name: '十一号', lightchat_id: '00000008', relation_active: false })
    await search
    await flush()
    expect(socket.last().id).toBe(1009)
    socket.onclose?.()
    await expect(sent).rejects.toThrow()
    await expect(session.applyFriend!(11, '你好', '同桌')).rejects.toThrow()
    await reconnect()
    socket.reply(1026, page)
    await flush()
    expect(socket.last().id).toBe(1025)
    const retry = session.applyFriend!(11, '你好', '同桌')
    socket.reply(1010, { error: 0 })
    expect(await retry).toBe('sent')
    session.close()
  })
})

describe('查找用户', () => {
  const eight = { uid: 8, name: '八号', lightchat_id: 'demoeight', sex: 2, relation_active: true, error: 0 }

  it('去掉首尾空白后发送字符串 uid，命中好友不覆盖本方备注', async () => {
    const { session } = await ready()
    const result = session.searchUser!('  demoeight　')
    expect(socket.last()).toEqual({ id: 1007, body: { uid: 'demoeight' } })
    socket.reply(1008, eight)
    expect(await result).toEqual({ kind: 'friend', id: 8 })
    expect(session.contacts[0].name).toBe('甲')
    session.close()
  })

  it('保留数字前导零，分别接受完整 ID 与数字回退，非好友资料不加入本地列表', async () => {
    const { session } = await ready()
    const exact = session.searchUser!('00000008')
    const fallback = session.searchUser!('008')
    expect(socket.last()).toEqual({ id: 1007, body: { uid: '00000008' } })
    socket.reply(1008, { ...eight, uid: 11, name: '十一号', lightchat_id: '00000008', relation_active: false })
    expect(await exact).toMatchObject({ kind: 'stranger', user: { id: 11, name: '十一号', handle: '00000008' } })
    await flush()
    expect(socket.last()).toEqual({ id: 1007, body: { uid: '008' } })
    socket.reply(1008, eight)
    expect(await fallback).toEqual({ kind: 'friend', id: 8 })
    expect(session.contacts.map(peer => peer.id)).toEqual([8, 10])
    expect(await session.conversations()).toHaveLength(1)
    session.close()
  })

  it('本人、未命中、单向关系或本地好友缺失都不允许跳转', async () => {
    const { session } = await ready()
    const self = session.searchUser!('7')
    socket.reply(1008, { ...eight, uid: 7, name: '七号', lightchat_id: 'demoseven', relation_active: false })
    expect(await self).toEqual({ kind: 'self' })
    const missing = session.searchUser!('demoeig')
    socket.reply(1008, { error: 1011 })
    expect(await missing).toEqual({ kind: 'missing' })
    for (const target of [{ ...eight, relation_active: false }, { ...eight, uid: 11, lightchat_id: 'demoeleven' }]) {
      const result = session.searchUser!(target.lightchat_id)
      socket.reply(1008, target)
      expect(await result).toMatchObject({ kind: 'stranger', user: { id: target.uid } })
    }
    // 搜索确认已是单向时，本地旧联系人不能让申请表误显示为已通过。
    expect(session.contacts[0].relation).toBe('inactive')
    session.close()
  })

  it.each([{ uid: 0 }, { uid: '8' }, { error: 1013 }, { lightchat_id: 'other' },
    { name: null }, { relation_active: 'true' }])('拒绝错误、字段异常或目标不匹配的应答（用例 %#）', async fields => {
    const { session } = await ready()
    const result = session.searchUser!('demoeight')
    socket.reply(1008, { ...eight, ...fields })
    await expect(result).rejects.toThrow()
    session.close()
  })

  it('断线后拒绝旧连接的结果，不发送无效输入或离线查找', async () => {
    const { session } = await ready()
    for (const value of [' ', 'a'.repeat(21), '甲', '1.5']) {
      expect(await session.searchUser!(value)).toEqual({ kind: 'missing' })
    }
    const result = session.searchUser!('8')
    socket.onclose?.()
    await expect(result).rejects.toThrow()
    await expect(session.searchUser!('8')).rejects.toThrow()
    expect(socket.send).toHaveBeenCalledTimes(3)
    session.close()
  })
})

describe('联系人资料', () => {
  const active = { error: 0, uid: 7, friend_id: 8, relation_active: true }

  it('登录与 1046 保留本人和好友的头像，换图同步会话，明确清空后不再使用缓存', async () => {
    const icon = 'media://avatar/avatar_1700000000000000_abcd'
    const next = 'media://avatar/avatar_' + 'd'.repeat(32)
    const peer = { ...login.friend_list[0], icon }
    const { session } = await ready({ ...login, icon, friend_list: [peer] })
    expect(session.account.avatarUrl).toBe(icon)
    expect(session.contacts[0].avatarUrl).toBe(icon)
    for (const [value, expected] of [[undefined, icon], [next, next], [undefined, next], ['', undefined]]) {
      const check = session.refreshFriend!(8)
      socket.reply(1046, { ...active, icon: value })
      expect(await check).toBe(true)
      expect(session.contacts[0].avatarUrl).toBe(expected)
      expect((await session.conversations())[0].peer.avatarUrl).toBe(expected)
    }
    const check = session.refreshFriend!(8)
    socket.reply(1046, { ...active, icon: ':/res/head_5.jpg' })
    expect(await check).toBe(true)
    expect(session.contacts[0].portrait).toBe(4)
    session.close()
  })

  it('登录时分别保留公开名字和本方备注，缺少性别时使用未知', async () => {
    const session = await connect()
    expect(session.contacts).toMatchObject([
      { name: '甲', remark: '甲', publicName: '八号', sex: 2 },
      { name: '十号', remark: '', publicName: '十号', sex: 0 },
    ])
    session.close()
  })

  it('资料刷新同步到已有会话，服务端不能替换本方备注，随后省略的字段仍然保留', async () => {
    const { session } = await ready()
    for (const fields of [{ name: ' 新名字 ', lightchat_id: 'updated', sex: 1, remark: '其他' }, {}]) {
      const check = session.refreshFriend!(8)
      socket.reply(1046, { ...active, ...fields })
      expect(await check).toBe(true)
      expect(session.contacts[0]).toMatchObject({
        name: '甲', remark: '甲', publicName: '新名字', handle: 'updated', sex: 1,
      })
      expect((await session.conversations())[0].peer).toEqual(session.contacts[0])
    }
    session.close()
  })

  it('空备注时跟随公开名字变化，清空名字后按 ID 显示且不把 ID 当成名字', async () => {
    const { session } = await ready()
    for (const [name, display, publicName] of [['新名字', '新名字', '新名字'], ['  ', 'demoten', ''], [undefined, 'demoten', '']]) {
      const check = session.refreshFriend!(10)
      socket.reply(1046, { ...active, friend_id: 10, name, lightchat_id: 'demoten' })
      expect(await check).toBe(true)
      expect(session.contacts[1]).toMatchObject({ name: display, publicName })
    }
    session.close()
  })

  it.each([0, 9, '1', null])('明确返回未知或异常性别时不沿用旧值（用例 %#）', async sex => {
    const { session } = await ready()
    const check = session.refreshFriend!(8)
    socket.reply(1046, { ...active, name: ' ', sex })
    expect(await check).toBe(true)
    expect(session.contacts[0]).toMatchObject({ name: '甲', publicName: '', sex: 0 })
    session.close()
  })

  it.each([{ friend_id: 10 }, { uid: 8 }, { relation_active: false }, { error: 1011 }])(
    '身份不符、失效或失败的查询不覆盖资料（用例 %#）', async override => {
      const { session } = await ready()
      const check = session.refreshFriend!(8)
      socket.reply(1046, { ...active, name: '其他', sex: 1, ...override })
      expect(await check).toBe(false)
      expect(session.contacts[0]).toMatchObject({ name: '甲', publicName: '八号', sex: 2 })
      session.close()
    })
})

describe('分块下载', () => {
  const file = { id: '11111111-2222-4333-8444-555555555555', name: '记录.bin', size: 16387 }
  const first = Uint8Array.from({ length: 16384 }, (_, i) => i % 256)
  const answer = (offset: number, changes = {}) => response({
    error: 0, file_id: file.id, file_size: file.size, offset, complete: offset === 16384,
    data: offset ? 'AP9B' : btoa(String.fromCharCode(...first)), ...changes,
  })
  function picker() {
    const writer = { write: vi.fn(), close: vi.fn(), abort: vi.fn().mockResolvedValue(undefined) }
    vi.stubGlobal('showSaveFilePicker', vi.fn(async () => ({ createWritable: async () => writer })))
    return writer
  }

  it('按消息和接收方票据取块，只在写完末块后提交，失败从最后写入位置重试', async () => {
    const session = await connect()
    const writer = picker()
    const task = session.downloads!.task(8, 41, file)
    http.mockResolvedValueOnce(answer(0)).mockRejectedValueOnce(new Error()).mockResolvedValueOnce(answer(16384))
    await task.start()
    expect(task.current()).toEqual({ state: 'failed', offset: 16384 })
    expect(writer.close).not.toHaveBeenCalled()
    await task.start()
    expect(task.current()).toEqual({ state: 'saved', offset: 16387 })
    expect(writer.write.mock.calls).toEqual([[first], [Uint8Array.of(0, 255, 65)]])
    expect(writer.close).toHaveBeenCalledOnce()
    const calls = http.mock.calls.slice(1)
    expect(calls.map(([url]) => url)).toEqual([0, 16384, 16384].map(offset =>
      '/file/download/chunk?file_id=' + file.id + '&offset=' + offset))
    for (const [, options] of calls) {
      expect(options).toMatchObject({ redirect: 'error', mode: 'same-origin', headers: {
        'X-LightChat-Uid': '7', 'X-LightChat-Message': '41', Authorization: 'Bearer ' + ticket.token,
      } })
    }
    session.close()
  })

  it('编号、总长、位置、结束标志或编码异常时不写入，不生成残缺文件', async () => {
    const session = await connect()
    const writer = picker()
    const task = session.downloads!.task(8, 41, file)
    for (const invalid of [
      { ok: false }, answer(0, { file_id: 'other' }), answer(0, { error: 1 }), answer(0, { file_size: 1 }),
      answer(0, { offset: 1 }), answer(0, { complete: true }), answer(0, { data: 'bad!' }),
      answer(0, { data: '' }), answer(0, { data: 'AA==' }),
    ]) {
      http.mockResolvedValueOnce(invalid)
      await task.start()
      expect(task.current()).toEqual({ state: 'failed', offset: 0 })
    }
    expect(writer.write).not.toHaveBeenCalled()
    for (const changes of [{ complete: false }, { data: 'AP9BAA==' }, { data: 'AP8=' }]) {
      if (!task.current().offset) http.mockResolvedValueOnce(answer(0))
      http.mockResolvedValueOnce(answer(16384, changes))
      await task.start()
      expect(task.current()).toEqual({ state: 'failed', offset: 16384 })
    }
    expect(writer.write).toHaveBeenCalledOnce()
    expect(writer.close).not.toHaveBeenCalled()
    session.close()
    expect(writer.abort).toHaveBeenCalledOnce()
  })

  it('超时可重试，退出后取消请求并丢弃临时文件', async () => {
    const session = await connect()
    const writer = picker()
    const task = session.downloads!.task(8, 41, file)
    for (const stop of ['超时', '退出']) {
      http.mockImplementationOnce((_, init) => new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => reject(new Error()))))
      const pending = task.start()
      await vi.advanceTimersByTimeAsync(0)
      if (stop === '超时') await vi.advanceTimersByTimeAsync(15000)
      else session.close()
      await pending
      expect(http.mock.calls.at(-1)![1].signal.aborted).toBe(true)
    }
    expect(writer.abort).toHaveBeenCalledOnce()
    expect(writer.close).not.toHaveBeenCalled()
  })
})

describe('分块上传', () => {
  const id = '11111111-2222-4333-8444-555555555555'
  const size = 16387
  const meta = { unique_id: id, file_id: id, file_name: '记录.bin', file_size: size }
  const fields = { uid: 7, token: ticket.token, ...meta }
  const answer = (offset: number, changes = {}) => response({
    ...meta, error: 0, offset, complete: offset === size, ...changes,
  })
  function sample() {
    const bytes = Uint8Array.from({ length: size }, (_, i) => i % 256)
    bytes.set([0, 255, 65], 16384)
    const file = new File([bytes], meta.file_name)
    const slice = vi.fn((start, end) => ({ arrayBuffer: async () => bytes.slice(start, end).buffer }))
    Object.defineProperty(file, 'slice', { value: slice })
    return { file, slice }
  }

  it('按应答顺序读 16 KiB 和三个尾字节，每次请求都带身份，进度只取确认值', async () => {
    const session = await connect()
    const { file, slice } = sample()
    const progress = vi.fn()
    http.mockResolvedValueOnce(answer(0)).mockResolvedValueOnce(answer(16384)).mockResolvedValueOnce(answer(size))
    await session.uploadFile!(id, file, new AbortController().signal, progress)
    expect(slice.mock.calls).toEqual([[0, 16384], [16384, size]])
    expect(progress.mock.calls).toEqual([[0], [16384], [size]])
    const requests = http.mock.calls.slice(1).map(([path, options]) => [path, JSON.parse(options.body)])
    expect(requests).toEqual([
      ['/file/upload/init', fields],
      ['/file/upload/chunk', { ...fields, offset: 0, category: 'file', data: expect.any(String) }],
      ['/file/upload/chunk', { ...fields, offset: 16384, category: 'file', data: 'AP9B' }],
    ])
    expect(Array.from(atob(requests[1][1].data), c => c.charCodeAt(0)))
      .toEqual(Array.from({ length: 16384 }, (_, i) => i % 256))
    session.close()
  })

  it('首块响应丢失后重新初始化，只读剩余字节，已完成时不发空块', async () => {
    const session = await connect()
    const { file, slice } = sample()
    const progress = vi.fn()
    const run = () => session.uploadFile!(id, file, new AbortController().signal, progress)
    http.mockResolvedValueOnce(answer(0)).mockRejectedValueOnce(new Error())
    await expect(run()).rejects.toThrow()
    http.mockResolvedValueOnce(answer(16384)).mockResolvedValueOnce(answer(size)).mockResolvedValueOnce(answer(size))
    await run()
    await run()
    expect(slice.mock.calls).toEqual([[0, 16384], [16384, size]])
    expect(progress.mock.calls).toEqual([[0], [16384], [size], [size]])
    session.close()
  })

  it('拒绝错误任务或文件信息、负数、无进展、越界和提前完成的偏移', async () => {
    const session = await connect()
    const { file, slice } = sample()
    const progress = vi.fn()
    const run = () => session.uploadFile!(id, file, new AbortController().signal, progress)
    for (const invalid of [
      answer(0, { file_id: 'other' }), answer(0, { unique_id: 'other' }), answer(0, { file_name: 'y' }),
      answer(0, { file_size: 1 }), answer(-1), answer(0.1), answer(size + 1), answer(size, { complete: false }),
      answer(0, { error: 6 }), { ok: false },
    ]) {
      http.mockResolvedValueOnce(invalid)
      await expect(run()).rejects.toThrow()
    }
    expect(progress).not.toHaveBeenCalled()
    expect(slice).not.toHaveBeenCalled()
    for (const invalid of [answer(0), answer(1), answer(16384, { complete: true }), answer(size)]) {
      http.mockResolvedValueOnce(answer(0)).mockResolvedValueOnce(invalid)
      await expect(run()).rejects.toThrow()
    }
    expect(progress.mock.calls).toEqual([[0], [0], [0], [0]])
    session.close()
  })

  it('读到短块时停止，移除、断线或超时取消在途请求', async () => {
    const session = await connect()
    const { file, slice } = sample()
    slice.mockReturnValueOnce({ arrayBuffer: async () => new ArrayBuffer(1) })
    http.mockResolvedValueOnce(answer(0))
    await expect(session.uploadFile!(id, file, new AbortController().signal, vi.fn())).rejects.toThrow()
    expect(http).toHaveBeenCalledTimes(2)
    for (const stop of ['移除', '超时', '断线']) {
      const request = new AbortController()
      http.mockImplementationOnce((_, init) => new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => reject(new Error()))))
      const failure = expect(session.uploadFile!(id, file, request.signal, vi.fn())).rejects.toThrow()
      if (stop === '移除') request.abort()
      else if (stop === '超时') await vi.advanceTimersByTimeAsync(15000)
      else session.close()
      await failure
      expect(http.mock.calls.at(-1)![1].signal.aborted).toBe(true)
    }
  })
})

describe('更换头像', () => {
  const file_id = 'avatar_' + 'a'.repeat(32)
  const url = 'media://avatar/' + file_id
  const png = 'data:image/png;base64,iVBORw0KGgo='
  const uploaded = { error: 0, file_id, media_url: url, file_name: 'avatar.png', file_size: 70 }
  const avatar = { url, png }

  it('上传携带本人的票据，1037 只发媒体地址，成功后保留预览和登录地址', async () => {
    const session = await connect()
    http.mockResolvedValueOnce(response(uploaded))
    expect(await session.uploadAvatar!(png)).toBe(url)
    expect(http.mock.calls[1][0]).toBe('/avatar/upload')
    expect(http.mock.calls[1][1].redirect).toBe('error')
    expect(JSON.parse(http.mock.calls[1][1].body)).toEqual({
      uid: 7, token: ticket.token, file_id: '', file_name: 'avatar.png', data: png.split(',')[1],
    })
    const saving = session.updateProfile!({ avatar })
    expect(socket.last()).toEqual({ id: 1037, body: { uid: 7, icon: url } })
    expect(session.account.avatarUrl).toBeUndefined()
    socket.reply(1038, { ...login, sex: 0, icon: url })
    await saving
    expect(session.account).toMatchObject({ avatarUrl: url, avatarPreview: png })
    const edit = session.updateProfile!({ sex: 2 })
    socket.reply(1038, { ...login, sex: 2, icon: url })
    await edit
    expect(session.account.avatarPreview).toBe(png)
    session.close()
    const again = await connect({ ...login, icon: url })
    expect(again.account.avatarUrl).toBe(url)
    expect(again.account.avatarPreview).toBeUndefined()
    again.close()
  })

  it('非头像编辑因帧长省略 icon 时，保留本人原有头像', async () => {
    for (const icon of [url, ':/res/head_2.jpg']) {
      const session = await connect({ ...login, icon })
      const edit = session.updateProfile!({ sex: 2 })
      socket.reply(1038, { ...login, sex: 2 })
      await edit
      if (icon === url) expect(session.account.avatarUrl).toBe(url)
      else expect(session.account.portrait).toBe(1)
      session.close()
    }
  })

  it('账号退出会停止在途下载，后续订阅不能再用旧票据', async () => {
    const session = await connect({ ...login, icon: url })
    http.mockImplementationOnce((_, init) => new Promise((_, reject) =>
      init.signal.addEventListener('abort', () => reject(new Error()))))
    session.avatars!.subscribe(url, vi.fn())
    expect(http.mock.calls[1][1].signal.aborted).toBe(false)
    session.close()
    expect(http.mock.calls[1][1].signal.aborted).toBe(true)
    session.avatars!.subscribe(url, vi.fn())
    expect(http).toHaveBeenCalledTimes(2)
  })

  it('同账号重连时只复用与登录头像地址匹配的预览', async () => {
    const { session } = await ready()
    const saving = session.updateProfile!({ avatar })
    socket.reply(1038, { ...login, sex: 0, icon: url })
    await saving
    for (const icon of [url, url.replace(/a{32}$/, 'b'.repeat(32))]) {
      socket.onclose!()
      await vi.advanceTimersByTimeAsync(1000)
      socket.open()
      socket.reply(1006, { ...login, icon })
      await flush()
      socket.reply(1026, page)
      await flush()
      expect(session.account.avatarUrl).toBe(icon)
      expect(session.account.avatarPreview).toBe(icon === url ? png : undefined)
    }
    session.close()
  })

  it('拒绝非 PNG、错误地址、编号不符或上传失败，不发资料更新', async () => {
    const session = await connect()
    await expect(session.uploadAvatar!('data:image/jpeg;base64,AA==')).rejects.toThrow()
    await expect(session.updateProfile!({ avatar: { png, url: 'other' } })).rejects.toThrow()
    expect(http).toHaveBeenCalledTimes(1)
    for (const extra of [{ error: 4 }, { file_id: 'other' }, { media_url: '' },
      { media_url: 'https://example.invalid/avatar' }, { file_size: 0 }]) {
      http.mockResolvedValueOnce(response({ ...uploaded, ...extra }))
      await expect(session.uploadAvatar!(png)).rejects.toThrow()
    }
    expect(socket.last().id).toBe(1005)
    session.close()
  })

  it('资料保存失败、地址或身份不符时保留原图，断线后取消上传', async () => {
    const session = await connect({ ...login, icon: ':/res/head_2.jpg' })
    const original = session.account
    for (const extra of [{ error: 1014 }, { uid: 8 }, { icon: url + '0' }, { icon: undefined }]) {
      const saving = session.updateProfile!({ avatar })
      socket.reply(1038, { ...login, sex: 0, icon: url, ...extra })
      await expect(saving).rejects.toThrow()
      expect(session.account).toBe(original)
    }
    http.mockResolvedValueOnce(response(uploaded))
    const pending = session.uploadAvatar!(png)
    socket.onclose!()
    await expect(pending).rejects.toThrow()
    expect(http.mock.calls[1][1].signal.aborted).toBe(true)
    await expect(session.uploadAvatar!(png)).rejects.toThrow()
    session.close()
  })
})

describe('编辑本人资料', () => {
  const saved = { error: 0, uid: 7, name: '晨光 🌙', sex: 1, lightchat_id: 'demoseven' }

  it('只发送当前编辑字段，等待 1038 后使用新资料，原联系人不变', async () => {
    const session = await connect({ ...login, sex: 1 })
    const contacts = session.contacts
    const pending = session.updateProfile!({ name: '　晨光 🌙 ' })
    expect(socket.last()).toEqual({ id: 1037, body: { uid: 7, name: '晨光 🌙' } })
    await expect(session.updateProfile!({ sex: 0 })).rejects.toThrow()
    expect(session.account).toMatchObject({ name: '七号', sex: 1 })
    socket.reply(1038, saved)
    await pending
    expect(session.account).toEqual({ id: 7, name: saved.name, sex: 1, handle: saved.lightchat_id })
    for (const sex of [2, 0, 1] as const) {
      const update = session.updateProfile!({ sex })
      expect(socket.last()).toEqual({ id: 1037, body: { uid: 7, sex } })
      socket.reply(1038, { ...saved, sex })
      await update
      expect(session.account).toMatchObject({ name: saved.name, sex })
    }
    expect(session.contacts).toBe(contacts)
    session.close()
  })

  it('拒绝无效输入，保留两种长度限制的边界', async () => {
    const session = await connect()
    for (const name of [' 　', 'x'.repeat(33), '好'.repeat(21) + 'ab', 'a\nb', '\ud800']) {
      await expect(session.updateProfile!({ name })).rejects.toThrow()
    }
    for (const sex of [3, -1, 1.5, '2']) {
      await expect(session.updateProfile!({ sex: sex as 1 })).rejects.toThrow()
    }
    expect(socket.last().id).toBe(1005)
    for (const name of ['x'.repeat(32), '好'.repeat(21) + 'a', '🌙'.repeat(16)]) {
      const update = session.updateProfile!({ name })
      socket.reply(1038, { ...saved, name, sex: 0 })
      await update
      expect(session.account.name).toBe(name)
    }
    session.close()
  })

  it.each([{ error: 1014 }, { uid: 8 }, { name: '不匹配' }, { lightchat_id: 'other' }, { sex: 3 },
    { sex: undefined }])('写入失败或返回字段不匹配时保留原值 %o', async override => {
    const session = await connect({ ...login, sex: 1 })
    const before = session.account
    const saving = session.updateProfile!({ name: saved.name })
    socket.reply(1038, { ...saved, ...override })
    await expect(saving).rejects.toThrow()
    expect(session.account).toBe(before)
    session.close()
  })

  const dates = { lightchat_id_updated_at: '2024-01-01', lightchat_id_next_update_date: '2024-12-31' }

  it('修改 ID 只发小写 ID，原值保存不要求日期，变更后以服务端日期为准', async () => {
    const session = await connect()
    const same = session.updateProfile!({ handle: 'DemoSeven' })
    socket.reply(1038, { ...login, sex: 0, lightchat_id_next_update_date: '' })
    await same
    expect(session.account.nextHandleDate).toBeUndefined()
    const update = session.updateProfile!({ handle: '  ABCD12345678 ' })
    expect(socket.last()).toEqual({ id: 1037, body: { uid: 7, lightchat_id: 'abcd12345678' } })
    expect(session.account.handle).toBe('demoseven')
    socket.reply(1038, { ...login, ...dates, sex: 0, lightchat_id: 'abcd12345678' })
    await update
    expect(session.account).toMatchObject({ handle: 'abcd12345678', nextHandleDate: '2024-12-31' })
    session.close()
  })

  it('占用和限期错误不覆盖原值，仅限期错误更新下次日期，修改其他资料仍可成功', async () => {
    const session = await connect()
    const taken = session.updateProfile!({ handle: 'demoeight' })
    socket.reply(1038, { error: 1016 })
    await expect(taken).rejects.toThrow('已被占用')
    expect(session.account.nextHandleDate).toBeUndefined()
    const limited = session.updateProfile!({ handle: 'newid007' })
    socket.reply(1038, { error: 1015, ...dates })
    await expect(limited).rejects.toThrow('一年内只能修改一次')
    expect(session.account).toMatchObject({ handle: 'demoseven', nextHandleDate: '2024-12-31' })
    const other = session.updateProfile!({ sex: 2 })
    socket.reply(1038, { ...login, ...dates, sex: 2 })
    await other
    expect(session.account).toMatchObject({ sex: 2, nextHandleDate: '2024-12-31' })
    session.close()
  })

  it('从登录恢复日期，拒绝无效 ID、错误回显和无效日期', async () => {
    const session = await connect({ ...login, ...dates })
    const before = session.account
    expect(before.nextHandleDate).toBe('2024-12-31')
    for (const handle of ['1234567', 'a'.repeat(13), 'abc defg', 'abc_1234']) {
      await expect(session.updateProfile!({ handle })).rejects.toThrow()
    }
    expect(socket.last().id).toBe(1005)
    for (const fields of [{ uid: 8 }, { lightchat_id: 'demoseven' },
        { lightchat_id_next_update_date: '2024-02-31' }, { error: 1015, uid: 8 }]) {
      const saving = session.updateProfile!({ handle: 'newid007' })
      socket.reply(1038, { ...login, sex: 0, lightchat_id: 'newid007', ...dates, ...fields })
      await expect(saving).rejects.toThrow()
      expect(session.account).toBe(before)
    }
    session.close()
  })

  it('性别应答不匹配时允许重试，断线后不重发资料更新，以登录快照为准', async () => {
    const { session } = await ready()
    const saving = session.updateProfile!({ sex: 2 })
    socket.reply(1038, { ...saved, name: '七号' })
    await expect(saving).rejects.toThrow()
    const retry = session.updateProfile!({ sex: 2 })
    socket.onclose!()
    await expect(retry).rejects.toThrow()
    await expect(session.updateProfile!({ sex: 0 })).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(1000)
    socket.open()
    socket.reply(1006, { ...login, sex: 2 })
    await flush()
    socket.reply(1026, page)
    await flush()
    expect(session.account).toMatchObject({ name: '七号', sex: 2 })
    expect(socket.send.mock.calls.map(([raw]) => JSON.parse(raw).id)).toEqual([1005, 1025])
    session.close()
  })
})

describe('删除联系人', () => {
  const reply = { error: 0, uid: 7, friend_id: 8 }

  it('应答前不清理，成功只移除本方指定联系人与会话，迟到的消息不能恢复入口', async () => {
    const { session, chat } = await ready()
    socket.reply(1019, push)
    const timers = vi.getTimerCount()
    expect(chat.send(9, '待确认')).toBe(true)
    const sent = socket.last()
    const remove = session.deleteFriend!(8)
    expect(socket.last()).toEqual({ id: 1043, body: { uid: 7, friend_id: 8 } })
    await expect(session.deleteFriend!(8)).rejects.toThrow()
    await expect(session.updateRemark!(8, '改名')).rejects.toThrow()
    const check = session.refreshFriend!(8)
    expect((await session.conversations())[0].unread).toBe(1)
    expect(session.contacts).toHaveLength(2)
    socket.reply(1044, reply)
    await remove
    expect(await check).toBe(false)
    expect(vi.getTimerCount()).toBe(timers)
    socket.reply(1018, ack(sent, 42))
    socket.reply(1019, push)
    expect(socket.last().id).toBe(1043)
    expect(chat.send(9, '再次发送')).toBe(false)
    expect(session.contacts.map(person => person.id)).toEqual([10])
    expect(await session.conversations()).toEqual([])
    await expect(session.deleteFriend!(8)).rejects.toThrow()
    session.close()
  })

  it('没有私聊也可删除，其他联系人和未读不变，立即可从搜索结果重新申请', async () => {
    const { session } = await ready()
    socket.reply(1019, push)
    const remove = session.deleteFriend!(10)
    socket.reply(1044, { ...reply, friend_id: 10 })
    await remove
    expect(session.contacts.map(person => person.id)).toEqual([8])
    expect(await session.conversations()).toMatchObject([{ id: 9, unread: 1 }])
    const found = session.searchUser!('demoten')
    socket.reply(1008, { error: 0, uid: 10, lightchat_id: 'demoten', name: '十号', relation_active: false })
    expect(await found).toMatchObject({ kind: 'stranger', user: { id: 10 } })
    const apply = session.applyFriend!(10, '你好', '十号')
    socket.reply(1010, { error: 0 })
    expect(await apply).toBe('sent')
    session.close()
  })

  it.each([{ error: 1014 }, { error: 1017 }, { uid: 10 }, { friend_id: 10 }, { error: undefined }])(
    '失败或错投保留联系人、备注和未读 %o', async fields => {
      const { session } = await ready()
      socket.reply(1019, push)
      const remove = session.deleteFriend!(8)
      socket.reply(1044, { ...reply, ...fields })
      await expect(remove).rejects.toThrow()
      expect(session.contacts[0]).toMatchObject({ name: '甲', relation: 'active' })
      expect(await session.conversations()).toMatchObject([{ id: 9, unread: 1 }])
      session.close()
    })

  it('丢失 1044 不自动重发，重连后按新联系人和私聊快照恢复', async () => {
    const { session } = await ready()
    const remove = session.deleteFriend!(8)
    socket.onclose!()
    await expect(remove).rejects.toThrow()
    expect(session.contacts[0].id).toBe(8)
    await vi.advanceTimersByTimeAsync(1000)
    socket.open()
    socket.reply(1006, { ...login, friend_list: login.friend_list.slice(1) })
    await flush()
    socket.reply(1026, { ...page, threads: [] })
    await flush()
    expect(session.contacts.map(person => person.id)).toEqual([10])
    expect(await session.conversations()).toEqual([])
    expect(socket.send.mock.calls.map(([frame]) => JSON.parse(frame).id)).toEqual([1005, 1025])
    session.close()
  })

  it('拒绝自己、陌生人、关系失效和已离线的操作', async () => {
    const { session } = await ready()
    for (const id of [7, 99]) await expect(session.deleteFriend!(id)).rejects.toThrow()
    const refresh = session.refreshFriend!(8)
    socket.reply(1046, { ...reply, relation_active: false })
    await refresh
    await expect(session.deleteFriend!(8)).rejects.toThrow()
    socket.onclose!()
    await expect(session.deleteFriend!(10)).rejects.toThrow()
    expect(socket.last().id).toBe(1045)
    session.close()
  })
})

describe('修改好友备注', () => {
  const reply = { error: 0, uid: 7, friend_id: 8, remark: '同桌 🌙' }

  it('按原协议提交，成功后同步联系人和私聊，保留公开资料和消息', async () => {
    const { session } = await ready()
    socket.reply(1019, push)
    const save = session.updateRemark!(8, '　同桌 🌙 ')
    expect(socket.last()).toEqual({ id: 1041, body: { uid: 7, friend_id: 8, remark: reply.remark } })
    expect(session.contacts[0].name).toBe('甲')
    socket.reply(1042, reply)
    await save
    expect(session.contacts[0]).toMatchObject({
      name: reply.remark, remark: reply.remark, publicName: '八号', sex: 2, handle: 'demoeight',
    })
    expect((await session.conversations())[0]).toMatchObject({
      peer: session.contacts[0], messages: [{ id: 41 }], unread: 1,
    })
    session.close()
  })

  it('无会话时也能保存 255 字节备注，随后的资料刷新保留新备注', async () => {
    const { session } = await ready()
    const remark = '好'.repeat(85)
    const save = session.updateRemark!(10, remark)
    const refresh = session.refreshFriend!(10)
    expect(socket.last()).toEqual({ id: 1041, body: { uid: 7, friend_id: 10, remark } })
    socket.reply(1042, { ...reply, friend_id: 10, remark })
    await save
    await flush()
    expect(socket.last().id).toBe(1045)
    socket.reply(1046, { error: 0, uid: 7, friend_id: 10, relation_active: true, name: '新名字' })
    expect(await refresh).toBe(true)
    expect(session.contacts[1]).toMatchObject({ name: remark, remark, publicName: '新名字', relation: 'active' })
    expect(await session.conversations()).toHaveLength(1)
    session.close()
  })

  it('拒绝空白、超长、损坏字符、无效联系人及重复在途写入', async () => {
    const { session } = await ready()
    for (const value of [' ', '　\t', '好'.repeat(85) + 'a', '好\0', '\uD800', 'a\nb']) {
      await expect(session.updateRemark!(8, value)).rejects.toThrow()
    }
    await expect(session.updateRemark!(7, '自己')).rejects.toThrow()
    await expect(session.updateRemark!(42, '其他')).rejects.toThrow()
    const save = session.updateRemark!(8, reply.remark)
    await expect(session.updateRemark!(8, '再次点击')).rejects.toThrow()
    socket.reply(1042, reply)
    await save
    expect(socket.send).toHaveBeenCalledTimes(3)
    session.close()
  })

  it.each([{ error: 1014 }, { friend_id: 10 }, { uid: 8 }, { remark: '不一致' }, { remark: undefined },
    { error: 1017, friend_id: 10 }])('失败或应答不匹配时保留原备注并允许重试（用例 %#）', async override => {
    const { session } = await ready()
    const save = session.updateRemark!(8, reply.remark)
    socket.reply(1042, { ...reply, ...override })
    await expect(save).rejects.toThrow()
    expect(session.contacts.map(p => p.name)).toEqual(['甲', '十号'])
    expect((await session.conversations())[0].peer.name).toBe('甲')
    const retry = session.updateRemark!(8, reply.remark)
    socket.reply(1042, reply)
    await retry
    expect(session.contacts[0].name).toBe(reply.remark)
    session.close()
  })

  it('保存时关系失效，保留原值并禁止继续修改和发送', async () => {
    const { session, chat } = await ready()
    const save = session.updateRemark!(8, reply.remark)
    socket.reply(1042, { error: 1017, uid: 7, friend_id: 8 })
    await expect(save).rejects.toThrow()
    expect(session.contacts[0]).toMatchObject({ relation: 'inactive', name: '甲' })
    await expect(session.updateRemark!(8, '其他')).rejects.toThrow()
    expect(chat.send(9, '好')).toBe(false)
    session.close()
  })

  it('连接中断后拒绝旧响应，重连以新登录的备注为准', async () => {
    const { session } = await ready()
    const old = socket
    const save = session.updateRemark!(8, reply.remark)
    old.onclose?.()
    await expect(save).rejects.toThrow()
    await expect(session.updateRemark!(8, '其他')).rejects.toThrow()
    await reconnect()
    socket.reply(1026, page)
    await flush()
    old.reply(1042, reply)
    expect(session.contacts[0].name).toBe('甲')
    expect(socket.last().id).toBe(1025)
    session.close()
  })
})

describe('从联系人发起首次私聊', () => {
  const relation = { error: 0, uid: 7, friend_id: 10, relation_active: true,
    name: '十号', lightchat_id: 'demoten' }
  const created = { error: 0, uid: 7, other_id: 10, thread_id: 12 }
  const first = { ...push, thread_id: 12, fromuid: 10 }
  const next = { ...thread, thread_id: 12, user2_id: 10, latest_message_id: 41, unread_count: 1 }

  it('历史查询期间串行检查关系，双击只创建一次，重开复用同一私聊和备注', async () => {
    const { session, chat } = await ready({ ...login, friend_list: [
      login.friend_list[0], { ...login.friend_list[1], remark: '丙' },
    ] })
    chat.view(9)
    const opening = session.openChat!(10)
    const again = session.openChat!(10)
    expect(socket.last().id).toBe(1029)
    socket.reply(1030, { ...history([]), last_message_id: 0 })
    await flush()
    expect(socket.last()).toEqual({ id: 1045, body: { uid: 7, friend_id: 10 } })
    socket.reply(1046, relation)
    await flush()
    expect(socket.last()).toEqual({ id: 1027, body: { uid: 7, other_id: 10 } })
    socket.reply(1028, created)
    expect(await Promise.all([opening, again])).toEqual([12, 12])
    expect(await session.conversations()).toMatchObject([{ id: 9 },
      { id: 12, peer: { id: 10, name: '丙', handle: 'demoten' }, unread: 0 }])
    const reopen = session.openChat!(10)
    expect(socket.last().id).toBe(1045)
    socket.reply(1046, relation)
    expect(await reopen).toBe(12)
    expect(socket.send.mock.calls.map(([s]) => JSON.parse(s).id)).toEqual([1005, 1025, 1029, 1045, 1027, 1045])
    expect(chat.send(12, '好')).toBe(true)
    expect(socket.last().body).toMatchObject({ fromuid: 7, touid: 10, thread_id: 12 })
    session.close()
  })

  it.each([{ relation_active: false }, { error: 1011 }, { friend_id: 8 }, { uid: 8 },
    { relation_active: 'true' }])('检查关系失败时不建聊（用例 %#）', async fields => {
    const { session } = await ready()
    const result = expect(session.openChat!(10)).rejects.toThrow()
    socket.reply(1046, { ...relation, ...fields })
    await result
    expect(socket.last().id).toBe(1045)
    expect(await session.conversations()).toHaveLength(1)
    session.close()
  })

  it.each([{ error: 1017 }, { other_id: 8 }, { uid: 8 }, { thread_id: 9 }, { thread_id: 0 }])(
    '拒绝错误、串号或冲突的建聊结果（用例 %#）', async fields => {
      const { session, chat } = await ready()
      const result = expect(session.openChat!(10)).rejects.toThrow()
      socket.reply(1046, relation)
      await flush()
      socket.reply(1028, { ...created, ...fields })
      await result
      expect(chat.send(12, '好')).toBe(false)
      expect(await session.conversations()).toMatchObject([{ id: 9, peer: { id: 8 } }])
      session.close()
    })

  it('新会话推送只查一次列表，合并快照、重复推送及历史，不影响原会话', async () => {
    const { session, chat } = await ready()
    chat.send(9, '待确认')
    socket.reply(1019, first)
    socket.reply(1019, first)
    expect(socket.last()).toEqual({ id: 1025, body: { uid: 7, thread_id: 0 } })
    expect(await session.conversations()).toHaveLength(1)
    socket.reply(1026, { ...page, threads: [thread, next] })
    await flush()
    const items = await session.conversations()
    expect(items).toMatchObject([{ id: 9, messages: [{ state: 'sending' }] },
      { id: 12, unread: 1, messages: [{ id: 41, text: '好' }] }])
    chat.view(12)
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 12, message_id: 0 } })
    socket.reply(1030, { ...history([41]), thread_id: 12, chat_datas: [{ ...historyRow(41, 10), thread_id: 12 }] })
    await flush()
    socket.reply(1019, first)
    expect((await session.conversations())[1]).toMatchObject({ sync: 'ready', unread: 1, messages: [{ id: 41 }] })
    session.close()
  })

  it('首条推送早于列表完成，未核实成员前不展示，错误匹配不能建聊', async () => {
    const session = await connect()
    const loading = session.conversations()
    socket.reply(1019, first)
    socket.reply(1026, page)
    await loading
    expect(socket.last().id).toBe(1025)
    socket.reply(1026, { ...page, threads: [thread, { ...next, user2_id: 11 }] })
    await flush()
    expect(await session.conversations()).toHaveLength(1)
    session.close()
  })

  it('建聊应答前收到首条推送，两个入口合并为一条会话，连续来信各计一次', async () => {
    const { session } = await ready()
    const opening = session.openChat!(10)
    socket.reply(1046, relation)
    await flush()
    socket.reply(1019, first)
    socket.reply(1019, { ...first, chat_datas: [{ ...row, message_id: 42 }] })
    expect(socket.last().id).toBe(1027)
    socket.reply(1028, created)
    expect(await opening).toBe(12)
    expect(socket.last().id).toBe(1025)
    socket.reply(1026, { ...page, threads: [thread, next] })
    await flush()
    socket.reply(1019, first)
    expect(await session.conversations()).toMatchObject([{ id: 9 },
      { id: 12, unread: 2, latestId: 42, messages: [{ id: 41 }, { id: 42 }] }])
    session.close()
  })

  it('重新核对关系时保留已知资料，旧的成功响应不能覆盖更新的失败', async () => {
    const { session } = await ready()
    const old = session.refreshFriend!(10)
    const latest = session.refreshFriend!(10)
    socket.reply(1046, relation)
    await flush()
    expect(await old).toBe(false)
    expect(session.contacts[1].relation).toBe('checking')
    socket.reply(1046, { ...relation, relation_active: false })
    expect(await latest).toBe(false)
    expect(session.contacts[1].relation).toBe('inactive')
    const retry = session.refreshFriend!(10)
    socket.reply(1046, { error: 0, uid: 7, friend_id: 10, relation_active: true })
    expect(await retry).toBe(true)
    expect(session.contacts[1]).toMatchObject({ name: '十号', relation: 'active' })
    session.close()
  })

  it('查询失败、关系失效及明确的发信拒绝均禁止继续发送或重试', async () => {
    const { session, chat } = await ready()
    const check = session.refreshFriend!(8)
    expect(chat.send(9, '好')).toBe(false)
    socket.reply(1046, { ...relation, friend_id: 8, error: 1011 })
    expect(await check).toBe(false)
    expect(chat.send(9, '好')).toBe(false)
    const retry = session.refreshFriend!(8)
    socket.reply(1046, { ...relation, friend_id: 8, name: '新名字' })
    expect(await retry).toBe(true)
    expect(chat.send(9, '好')).toBe(true)
    const key = socket.last().body.text_array[0].unique_id
    socket.reply(1018, { error: 1017, fromuid: 7, touid: 8, thread_id: 9 })
    expect((await session.conversations())[0]).toMatchObject({
      peer: { name: '甲', relation: 'inactive' }, messages: [{ state: 'failed' }],
    })
    expect(chat.send(9, '好')).toBe(false)
    chat.retry(9, key)
    expect(socket.send).toHaveBeenCalledTimes(5)
    session.close()
  })

  it('退出期间取消排队的建聊，不处理迟到的查询结果', async () => {
    const { session, chat } = await ready()
    chat.view(9)
    const opening = expect(session.openChat!(10)).rejects.toThrow()
    session.close()
    socket.reply(1030, history([41]))
    await opening
    expect(socket.last().id).toBe(1029)
  })
})

describe('历史和已读同步', () => {
  it('列表快照、提前推送及乱序历史按服务端 ID 合并，未读不重复累计', async () => {
    const session = await connect()
    const result = session.conversations()
    socket.reply(1019, push)
    socket.reply(1026, { ...page, threads: [{ ...thread, latest_message_id: 42, unread_count: 1 }] })
    expect((await result)[0].unread).toBe(1)
    const chat = session.messaging!
    chat.view(9)
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 9, message_id: 0 } })
    socket.reply(1019, { ...push, chat_datas: [{ ...row, message_id: 46 }, { ...row, message_id: 43 }] })
    socket.reply(1030, { ...history([41, 42], true), chat_datas: [historyRow(42, 7), historyRow(41)] })
    await flush()
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 9, message_id: 42 } })
    chat.markRead(9, 46)
    expect(socket.last().id).toBe(1029)
    socket.reply(1030, history([43, 45, 46]))
    await flush()
    const [item] = await session.conversations()
    expect(item.sync).toBe('ready')
    expect(item.unread).toBe(4)
    expect(item.messages.map(m => m.id)).toEqual([41, 42, 43, 45, 46])
    expect(item.messages[1].mine).toBe(true)
    chat.markRead(9, 45)
    expect(socket.last().id).toBe(1029)
    chat.markRead(9, 46)
    const mark = socket.last()
    expect(mark).toEqual({ id: 1039, body: { uid: 7, thread_id: 9, last_read_message_id: 46 } })
    socket.reply(1019, { ...push, chat_datas: [{ ...row, message_id: 50 }] })
    socket.reply(1040, { ...mark.body, error: 0 })
    await flush()
    expect((await session.conversations())[0].unread).toBe(1)
    chat.markRead(9, 50)
    expect(socket.last().body).toEqual({ thread_id: 9, message_id: 46 })
    socket.reply(1030, history([48, 50]))
    await flush()
    expect((await session.conversations())[0].unread).toBe(2)
    chat.markRead(9, 50)
    socket.reply(1040, { ...socket.last().body, error: 0 })
    await flush()
    socket.reply(1019, push)
    expect((await session.conversations())[0].unread).toBe(0)
    chat.view()
    chat.view(9)
    expect(socket.last().body).toEqual({ thread_id: 9, message_id: 50 })
    socket.reply(1030, { error: 0, thread_id: 9, last_message_id: 50, load_more: false })
    await flush()
    expect((await session.conversations())[0].messages).toHaveLength(7)
    session.close()
  })

  it('跨会话切换只缓存旧页，返回后从该会话已完成的游标续拉', async () => {
    const session = await connect()
    const loading = session.conversations()
    socket.reply(1026, { ...page, threads: [thread, { ...thread, thread_id: 12, user2_id: 10 }] })
    await loading
    const chat = session.messaging!
    chat.view(9)
    chat.view(12)
    expect(socket.last().body.thread_id).toBe(9)
    socket.reply(1030, history([41], true))
    await flush()
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 12, message_id: 0 } })
    socket.reply(1030, { ...history([44]), thread_id: 12, chat_datas: [{ ...historyRow(44, 10), thread_id: 12 }] })
    await flush()
    chat.markRead(9, 41)
    expect(socket.last().id).toBe(1029)
    chat.markRead(12, 44)
    expect(socket.last().body.thread_id).toBe(12)
    chat.view(9)
    socket.reply(1040, { ...socket.last().body, error: 0 })
    await flush()
    expect(socket.last().body).toEqual({ thread_id: 9, message_id: 41 })
    socket.reply(1030, history([47]))
    await flush()
    const items = await session.conversations()
    expect(items.map(t => t.messages.map(m => m.id))).toEqual([[41, 47], [44]])
    expect(items.map(t => t.unread)).toEqual([2, 0])
    session.close()
  })

  it('历史先于 ACK 返回时只合并匹配的客户端标识，旧版数字 0 不参与匹配', async () => {
    const { session, chat, messages } = await ready()
    chat.send(9, '好')
    const first = socket.last()
    chat.send(9, '好')
    const second = socket.last()
    chat.view(9)
    socket.reply(1030, { ...history([40, 41]), chat_datas: [
      historyRow(40, 7), { ...historyRow(41, 7), client_id: first.body.text_array[0].unique_id },
    ] })
    await flush()
    expect(await messages()).toHaveLength(3)
    expect(await messages()).toContainEqual(expect.objectContaining({ id: second.body.text_array[0].unique_id }))
    socket.reply(1018, ack(first))
    socket.reply(1018, ack(second, 42))
    await vi.advanceTimersByTimeAsync(16000)
    expect((await messages()).map(m => m.id)).toEqual([40, 41, 42])
    expect((await session.conversations())[0].unread).toBe(0)
    session.close()
  })

  it.each([
    { error: 1013 }, { thread_id: 12 }, { last_message_id: 50 },
    { chat_datas: [], load_more: true, last_message_id: 0 },
    { chat_datas: [historyRow(40), historyRow(41, 10)] },
    { chat_datas: [{ ...historyRow(41), thread_id: 12 }] },
    { chat_datas: [{ ...historyRow(41), msg_content: null }] },
  ])('历史页异常时不显示半页或推进游标，允许重试（用例 %#）', async override => {
    const { session, chat, messages } = await ready()
    chat.view(9)
    socket.reply(1030, { ...history([41]), ...override })
    await flush()
    expect((await session.conversations())[0].sync).toBe('error')
    expect(await messages()).toHaveLength(0)
    chat.view(9)
    expect(socket.last().body.message_id).toBe(0)
    socket.reply(1030, history([41]))
    await flush()
    expect((await session.conversations())[0].sync).toBe('ready')
    session.close()
  })

  it.each([{ error: 1013 }, { uid: 8 }, { thread_id: 10 }, { last_read_message_id: 40 }])(
    '拒绝异常已读回显并保留未读，重新同步后可确认（用例 %#）', async override => {
      const { session, chat } = await ready()
      chat.view(9)
      socket.reply(1030, history([41]))
      await flush()
      chat.markRead(9, 41)
      socket.reply(1040, { ...socket.last().body, error: 0, ...override })
      await flush()
      expect((await session.conversations())[0]).toMatchObject({ sync: 'readError', unread: 1 })
      chat.view(9)
      expect(socket.last().body.message_id).toBe(41)
      socket.reply(1030, { ...history([]), last_message_id: 41 })
      await flush()
      chat.markRead(9, 41)
      socket.reply(1040, { ...socket.last().body, error: 0 })
      await flush()
      expect((await session.conversations())[0].unread).toBe(0)
      session.close()
    })
})

async function reconnect() {
  await vi.advanceTimersByTimeAsync(1000)
  socket.open()
  expect(socket.last()).toEqual({ id: 1005, body: { uid: 7, token: ticket.token } })
  socket.reply(1006, login)
  await flush()
  expect(socket.last()).toEqual({ id: 1025, body: { uid: 7, thread_id: 0 } })
}

describe('心跳与重连', () => {
  it('心跳和历史各自等待应答，收到心跳后保持连接，退出清理所有计时器', async () => {
    const { session, chat } = await ready()
    await vi.advanceTimersByTimeAsync(19999)
    chat.view(9)
    expect(socket.last().id).toBe(1029)
    await vi.advanceTimersByTimeAsync(1)
    expect(socket.last()).toEqual({ id: 1023, body: { fromuid: 7 } })
    socket.reply(1024, { error: 0 })
    socket.reply(1030, history([41]))
    await vi.advanceTimersByTimeAsync(20000)
    expect((await session.conversations())[0].sync).toBe('ready')
    expect(socket.last().id).toBe(1023)
    socket.reply(1024, { error: 0 })
    await vi.advanceTimersByTimeAsync(15000)
    expect(socket.close).not.toHaveBeenCalled()
    session.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('未收到心跳应答时断开旧连接，只用原路径和内存中的令牌重连', async () => {
    const { session } = await ready()
    const before = socket
    const change = vi.fn()
    const unsubscribe = session.connection!.subscribe(change)
    await vi.advanceTimersByTimeAsync(29999)
    expect(session.connection!.online()).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(before.close).toHaveBeenCalledOnce()
    expect(session.connection!.online()).toBe(false)
    expect(session.closed.aborted).toBe(false)
    await reconnect()
    expect(socket).not.toBe(before)
    expect(socket.url.href).toBe(before.url.href)
    expect(session.connection!.online()).toBe(false)
    socket.reply(1026, page)
    await flush()
    expect(change).toHaveBeenCalledTimes(2)
    expect(session.connection!.online()).toBe(true)
    expect(http).toHaveBeenCalledOnce()
    unsubscribe()
    socket.onclose?.()
    await vi.advanceTimersByTimeAsync(999)
    const old = socket
    await vi.advanceTimersByTimeAsync(1)
    expect(socket).not.toBe(old)
    expect(change).toHaveBeenCalledTimes(2)
    session.close()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('重试逐次退避，到达上限后结束登录，不会重复安排计时器', async () => {
    const { session } = await ready()
    socket.onerror?.()
    socket.onclose?.()
    for (const delay of [1000, 2000, 4000, 8000, 16000]) {
      const previous = socket
      expect(vi.getTimerCount()).toBe(1)
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(socket).toBe(previous)
      await vi.advanceTimersByTimeAsync(1)
      expect(socket).not.toBe(previous)
      socket.onclose?.()
    }
    expect(session.closed.aborted).toBe(true)
    expect(session.closed.reason).not.toBeInstanceOf(SessionReplaced)
    expect(vi.getTimerCount()).toBe(0)
    expect(http).toHaveBeenCalledOnce()
  })

  it.each(['waiting', 'opening', 'authenticating', 'loading'])(
    '退出时取消旧账号的重连，后续登录不受影响（%s）', async phase => {
      const { session, chat } = await ready()
      socket.onerror?.()
      if (phase !== 'waiting') await vi.advanceTimersByTimeAsync(1000)
      if (phase === 'authenticating' || phase === 'loading') socket.open()
      if (phase === 'loading') {
        socket.reply(1006, login)
        await flush()
      }
      const old = socket
      session.close()
      await flush()
      expect(vi.getTimerCount()).toBe(0)
      http.mockResolvedValueOnce(response({ ...ticket, uid: 8 }))
      const next = start()
      await flush()
      socket.open()
      socket.reply(1006, { uid: 8, name: '八号', error: 0 })
      const current = await next
      const fresh = socket
      old.open()
      old.reply(1006, login)
      old.reply(1026, page)
      old.reply(1019, push)
      await vi.advanceTimersByTimeAsync(17000)
      expect(socket).toBe(fresh)
      expect(current.account.id).toBe(8)
      expect(current.contacts).toEqual([])
      expect(current.connection!.online()).toBe(true)
      expect(chat.send(9, '好')).toBe(false)
      current.close()
      expect(vi.getTimerCount()).toBe(0)
    })

  it.each([{ error: 1010 }, { error: 1011 }, { uid: 8 }])(
    '重连鉴权被拒或身份不一致时立即结束（用例 %#）', async fields => {
      const { session } = await ready()
      socket.onclose?.()
      await vi.advanceTimersByTimeAsync(1000)
      socket.open()
      socket.reply(1006, { ...login, ...fields })
      await flush()
      expect(session.closed.aborted).toBe(true)
      expect(session.closed.reason).not.toBeInstanceOf(SessionReplaced)
      expect(socket.close).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    })

  it.each(['在线', '重连鉴权', '重连加载列表'])('%s时收到下线通知后不争抢登录，随后断开不覆盖原因', async phase => {
    const { session } = await ready()
    if (phase !== '在线') {
      socket.onclose?.()
      await vi.advanceTimersByTimeAsync(1000)
      socket.open()
      if (phase === '重连加载列表') {
        socket.reply(1006, login)
        await flush()
        expect(socket.last().id).toBe(1025)
      }
    }
    const current = socket
    const close = current.onclose!
    current.reply(1021, { uid: 7, error: 0 })
    close()
    await vi.advanceTimersByTimeAsync(60000)
    expect(socket).toBe(current)
    expect(current.close).toHaveBeenCalledOnce()
    expect(session.closed.aborted).toBe(true)
    expect(session.closed.reason).toBeInstanceOf(SessionReplaced)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([null, { uid: 7 }, { error: 0 }, { error: 1, uid: 7 },
    { error: '0', uid: 7 }, { error: 0, uid: '7' }, { error: 0, uid: 8 }])(
    '异常下线通知沿用协议错误处理，不声称异地登录（用例 %#）', async body => {
      const { session } = await ready()
      socket.reply(1021, body)
      expect(session.closed.aborted).toBe(true)
      expect(session.closed.reason).not.toBeInstanceOf(SessionReplaced)
      expect(vi.getTimerCount()).toBe(0)
    })

  it('重连成功后旧连接迟到的下线通知不影响新连接', async () => {
    const { session } = await ready()
    const late = socket.onmessage!
    socket.onclose?.()
    await reconnect()
    socket.reply(1026, page)
    await flush()
    late({ data: JSON.stringify({ id: 1021, body: { uid: 7, error: 0 } }) })
    expect(session.closed.aborted).toBe(false)
    expect(session.connection!.online()).toBe(true)
    expect(socket.close).not.toHaveBeenCalled()
    session.close()
  })

  it('首次加载超时后自动恢复列表，随后能重新订阅会话', async () => {
    const session = await connect()
    const observe = vi.fn()
    session.messaging!.subscribe(observe)
    const failed = expect(session.conversations()).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(15000)
    await failed
    await reconnect()
    socket.reply(1026, page)
    await flush()
    expect(observe).toHaveBeenCalledWith(expect.arrayContaining([expect.objectContaining({ id: 9 })]))
    expect(session.connection!.online()).toBe(true)
    session.close()
  })

  it('重连从旧游标补拉，合并待确认和交错推送，不会重复发信或累计未读', async () => {
    const { session, chat, messages } = await ready()
    chat.view(9)
    socket.reply(1030, history([41]))
    await flush()
    chat.send(9, '好')
    const key = socket.last().body.text_array[0].unique_id
    const old = socket
    socket.onclose?.()
    expect(chat.send(9, '好')).toBe(false)
    chat.retry(9, key)
    expect(await messages()).toMatchObject([{ id: 41 }, { id: key, state: 'timeout' }])
    await reconnect()
    socket.reply(1019, { ...push, chat_datas: [{ ...row, message_id: 43 }, { ...row, message_id: 44 }] })
    socket.reply(1026, { ...page, threads: [{ ...thread, latest_message_id: 43, unread_count: 2 }] })
    await flush()
    expect(socket.last()).toEqual({ id: 1029, body: { thread_id: 9, message_id: 41 } })
    old.reply(1019, { ...push, chat_datas: [{ ...row, message_id: 50 }] })
    socket.reply(1030, { ...history([42, 43, 44]), chat_datas: [
      { ...historyRow(42, 7), client_id: key }, historyRow(43), historyRow(44),
    ] })
    await flush()
    expect((await messages()).map(m => m.id)).toEqual([41, 42, 43, 44])
    expect((await session.conversations())[0].unread).toBe(3)
    expect(socket.send.mock.calls.map(([data]) => JSON.parse(data).id)).toEqual([1005, 1025, 1029])
    chat.markRead(9, 44)
    socket.reply(1040, { ...socket.last().body, error: 0 })
    await flush()
    expect((await session.conversations())[0].unread).toBe(0)
    expect(chat.send(9, '好')).toBe(true)
    expect(socket.last().id).toBe(1017)
    session.close()
  })
})
