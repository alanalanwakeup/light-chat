import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { Downloads } from './downloads'
import { TextChat } from './messages'
import { SessionReplaced, type Account, type ApplicationList, type ChatClient, type Conversation, type Session } from './client'

const account: Account = { id: 7, name: '测试用户' }
const threads: Conversation[] = [
  { id: 30, peer: { id: 1, name: '朋友甲' }, messages: [] },
  { id: 31, peer: { id: 3, name: 'Lin' },
    messages: [{ id: 8, mine: false, text: '早上好', time: '09:20' }] },
]

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

function setup() {
  const conversations = vi.fn<Session['conversations']>().mockResolvedValue(threads)
  function session(): Session {
    const controller = new AbortController()
    return {
      account,
      contacts: [...threads.map(t => t.peer), { id: 5, name: '朋友乙', handle: 'other' }],
      conversations, closed: controller.signal, close: () => controller.abort(),
    }
  }
  const client = {
    login: vi.fn<ChatClient['login']>().mockImplementation(async () => session()),
    register: vi.fn<ChatClient['register']>().mockResolvedValue('created'),
    resetPassword: vi.fn<ChatClient['resetPassword']>().mockResolvedValue('reset'),
    requestCode: vi.fn<ChatClient['requestCode']>().mockResolvedValue('sent'),
  }
  function enableChat(query?: ConstructorParameters<typeof TextChat>[3], connection?: Session['connection']) {
    const active = session()
    const write = vi.fn()
    const chat = new TextChat(account.id, write, active.closed, query)
    chat.initialize(threads)
    client.login.mockResolvedValueOnce({ ...active, messaging: chat, connection })
    return { chat, write }
  }
  render(<App client={client} />)
  const user = userEvent.setup()
  async function enter() {
    await user.clear(email())
    await user.type(email(), 'a@b.cn')
    await user.type(password(), 'x')
    await user.click(button('登录'))
  }
  return { user, client, enter, conversations, session, enableChat }
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const email = () => screen.getByLabelText('邮箱')
const password = () => screen.getByLabelText('密码')
const draft = () => screen.getByLabelText('消息草稿')

function expectTotal(count: number) {
  const chats = button('会话')
  if (count) {
    expect(chats.textContent).toBe(count > 99 ? '99+' : String(count))
    expect(chats).toHaveAttribute('aria-description', '共 ' + count + ' 条未读消息')
  } else {
    expect(chats).toBeEmptyDOMElement()
    expect(chats).not.toHaveAttribute('aria-description')
  }
}

describe('登录', () => {
  it.each([
    ['', '', '请输入邮箱地址'],
    ['word', 'a', '请输入有效的邮箱地址'],
    ['user@@example.invalid', 'a', '请输入有效的邮箱地址'],
    ['user@example.invalid', '   ', '请输入密码'],
  ])('拒绝无效输入（用例 %#）', async (mail, value, reason) => {
    const { user, client, conversations } = setup()
    if (mail) await user.type(email(), mail)
    if (value) await user.type(password(), value)
    await user.click(button('登录'))
    expect(await screen.findByRole('alert')).toHaveTextContent(reason)
    expect(client.login).not.toHaveBeenCalled()
    expect(conversations).not.toHaveBeenCalled()
  })

  it('仅清理邮箱两侧的空格，切换密码可见性后通过回车提交', async () => {
    const { user, client, conversations } = setup()
    await user.type(email(), ' user@example.invalid ')
    await user.type(password(), ' a ')
    expect(password()).toHaveAttribute('type', 'password')
    await user.click(button('显示密码'))
    expect(password()).toHaveAttribute('type', 'text')
    await user.click(button('隐藏密码'))
    await user.type(password(), '{Enter}')
    expect(client.login).toHaveBeenCalledWith({ email: 'user@example.invalid', password: ' a ' }, expect.any(AbortSignal))
    await screen.findByRole('log')
    expect(conversations).toHaveBeenCalledTimes(1)
  })

  it('登录期间禁用其他入口，等待登录成功后再加载会话', async () => {
    const { enter, client, session, conversations, user } = setup()
    const login = deferred<Session>()
    client.login.mockReturnValue(login.promise)
    await enter()
    expect(await screen.findByRole('button', { name: '登录中…' })).toBeDisabled()
    expect(button('体验离线演示')).toBeDisabled()
    expect(button('注册')).toBeDisabled()
    expect(button('忘记密码')).toBeDisabled()
    await user.click(button('体验离线演示'))
    expect(client.login).toHaveBeenCalledTimes(1)
    expect(conversations).not.toHaveBeenCalled()
    await act(async () => login.resolve(session()))
    expect(conversations).toHaveBeenCalledTimes(1)
  })

  it('登录错误不显示底层异常，修改输入后可以重试', async () => {
    const { user, client, enter } = setup()
    client.login.mockRejectedValueOnce(new Error('内部诊断'))
    await enter()
    expect(await screen.findByRole('alert')).toHaveTextContent('登录失败')
    expect(screen.queryByText(/内部诊断/)).not.toBeInTheDocument()
    await user.type(email(), 'a')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await enter()
    expect(await screen.findByText(account.name)).toBeVisible()
  })

  it('离线演示不会调用真实登录接口', async () => {
    const { user, client } = setup()
    await user.click(button('体验离线演示'))
    expect(await screen.findByRole('log')).toBeVisible()
    await user.type(draft(), '预览')
    expect(button('发送消息')).toBeDisabled()
    expect(client.login).not.toHaveBeenCalled()
  })
})

describe('提交注册', () => {
  const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  const mail = 'signup@example.invalid'
  const pass = 'a'.repeat(6)
  function fill() {
    const { client } = setup()
    fireEvent.click(button('注册'))
    change('名字', '　晨光 ')
    change('邮箱', ' ' + mail + ' ')
    change('密码', pass)
    change('确认密码', pass)
    change('验证码', ' 0a3f ')
    return client
  }

  it('两处口令可独立显隐，输入错误时留在原页', () => {
    const client = fill()
    fireEvent.click(button('显示密码'))
    expect(password()).toHaveAttribute('type', 'text')
    expect(screen.getByLabelText('确认密码')).toHaveAttribute('type', 'password')
    fireEvent.click(button('显示确认密码'))
    expect(screen.getByLabelText('确认密码')).toHaveAttribute('type', 'text')
    fireEvent.click(button('隐藏密码'))
    expect(password()).toHaveAttribute('type', 'password')
    for (const [field, bad, reason, valid] of [
      ['名字', '　', '名字不能为空', '晨光'], ['名字', 'x'.repeat(33), '32', '晨光'],
      ['邮箱', 'bad', '邮箱地址', mail], ['密码', pass.slice(1), '6 至 15', pass],
      ['密码', pass.repeat(3), '6 至 15', pass], ['密码', pass + ' ', '仅支持', pass],
      ['确认密码', pass + 'a', '不一致', pass], ['验证码', '0A3f', '四位', '0a3f'],
    ]) {
      change(field, bad)
      fireEvent.click(button('确认注册'))
      expect(screen.getByRole('alert')).toHaveTextContent(reason)
      change(field, valid)
    }
    expect(client.register).not.toHaveBeenCalled()
  })

  it('阻止重复请求，倒计时五秒只带回邮箱', async () => {
    const client = fill()
    const pending = deferred<'created'>()
    client.register.mockReturnValueOnce(pending.promise)
    vi.useFakeTimers()
    try {
      await act(async () => { fireEvent.click(button('获取')) })
      fireEvent.click(button('确认注册'))
      expect(client.register).toHaveBeenCalledWith({
        name: '晨光', email: mail, password: pass, confirm: pass, code: '0a3f',
      }, expect.any(AbortSignal))
      expect(button('确认注册')).toBeDisabled()
      expect(button('返回登录')).toBeDisabled()
      expect(email()).toBeDisabled()
      fireEvent.click(button('确认注册'))
      expect(client.register).toHaveBeenCalledOnce()
      await act(async () => pending.resolve('created'))
      expect(screen.getByRole('status')).toHaveTextContent('5 秒后返回登录')
      act(() => vi.advanceTimersByTime(4999))
      expect(screen.getByRole('status')).toHaveTextContent('1 秒后返回登录')
      act(() => vi.advanceTimersByTime(1))
      expect(email()).toHaveValue(mail)
      expect(password()).toHaveValue('')
      expect(client.login).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('错误或过期只清验证码，写库失败保留表单并可重试，提前返回取消计时', async () => {
    const client = fill()
    client.register.mockResolvedValueOnce('wrong').mockResolvedValueOnce('expired')
      .mockResolvedValueOnce('duplicate').mockRejectedValueOnce(new Error('内部信息'))
    for (const reason of ['验证码错误', '验证码已失效', '该邮箱已注册', '注册失败']) {
      change('验证码', '0a3f')
      await act(async () => { fireEvent.click(button('确认注册')) })
      expect(screen.getByRole('alert')).toHaveTextContent(reason)
      expect(screen.getByLabelText('验证码')).toHaveValue(reason.startsWith('验证码') ? '' : '0a3f')
      expect(password()).toHaveValue(pass)
    }
    vi.useFakeTimers()
    try {
      await act(async () => { fireEvent.click(button('确认注册')) })
      fireEvent.click(button('返回登录'))
      expect(email()).toHaveValue(mail)
      expect(password()).toHaveValue('')
      fireEvent.click(button('忘记密码'))
      act(() => vi.advanceTimersByTime(6000))
      expect(screen.getByRole('heading')).toHaveTextContent('忘记密码')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('忘记密码', () => {
  const change = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  const mail = 'user@example.invalid'
  const pass = 'b'.repeat(6)
  function fill() {
    const { client } = setup()
    fireEvent.click(button('忘记密码'))
    expect(screen.getByLabelText('LightChat ID')).toHaveFocus()
    change('LightChat ID', ' sunny007　')
    change('邮箱', ' ' + mail + ' ')
    change('验证码', ' 0a3f ')
    change('新密码', pass)
    return client
  }

  it('只填一次新密码，可切换显隐，校验 ID、邮箱、验证码和原始口令', () => {
    const client = fill()
    expect(screen.queryByLabelText('确认密码')).toBeNull()
    expect(screen.getByLabelText('新密码')).toHaveAttribute('type', 'password')
    fireEvent.click(button('显示新密码'))
    expect(screen.getByLabelText('新密码')).toHaveAttribute('type', 'text')
    fireEvent.click(button('隐藏新密码'))
    for (const [field, bad, reason, valid] of [
      ['LightChat ID', '　', '不能为空', 'sunny007'], ['LightChat ID', '字'.repeat(21), '有效', 'sunny007'],
      ['邮箱', 'bad', '邮箱地址', mail], ['验证码', '0A3F', '四位', '0a3f'],
      ['新密码', pass.slice(1), '6 至 15', pass], ['新密码', pass.repeat(3), '6 至 15', pass],
      ['新密码', pass + ' ', '仅支持', pass],
    ]) {
      change(field, bad)
      fireEvent.click(button('确认'))
      expect(screen.getByRole('alert')).toHaveTextContent(reason)
      change(field, valid)
    }
    expect(client.resetPassword).not.toHaveBeenCalled()
    expect(client.register).not.toHaveBeenCalled()
  })

  it('只发一次重置，五秒后返回登录，仅预填邮箱', async () => {
    const client = fill()
    const pending = deferred<'reset'>()
    client.resetPassword.mockReturnValueOnce(pending.promise)
    vi.useFakeTimers()
    try {
      fireEvent.click(button('确认'))
      expect(client.resetPassword).toHaveBeenCalledWith({
        handle: 'sunny007', email: mail, password: pass, code: '0a3f',
      }, expect.any(AbortSignal))
      for (const title of ['确认', '获取', '返回登录']) expect(button(title)).toBeDisabled()
      for (const label of ['LightChat ID', '邮箱', '新密码', '验证码']) expect(screen.getByLabelText(label)).toBeDisabled()
      fireEvent.click(button('确认'))
      expect(client.resetPassword).toHaveBeenCalledOnce()
      await act(async () => pending.resolve('reset'))
      expect(screen.getByRole('heading')).toHaveTextContent('重置成功')
      act(() => vi.advanceTimersByTime(4999))
      expect(screen.getByRole('status')).toHaveTextContent('1 秒后返回登录')
      act(() => vi.advanceTimersByTime(1))
      expect(email()).toHaveValue(mail)
      expect(password()).toHaveValue('')
      expect(client.login).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('错误或过期只清验证码，身份不匹配或更新失败保留表单，成功后可以立即返回', async () => {
    const client = fill()
    client.resetPassword.mockResolvedValueOnce('wrong').mockResolvedValueOnce('expired')
      .mockResolvedValueOnce('identity').mockRejectedValueOnce(new Error('内部错误'))
    for (const reason of ['验证码错误', '验证码已失效', 'LightChat ID 与邮箱不匹配', '重置密码失败']) {
      change('验证码', '0a3f')
      await act(async () => { fireEvent.click(button('确认')) })
      expect(screen.getByRole('alert')).toHaveTextContent(reason)
      expect(screen.getByLabelText('验证码')).toHaveValue(reason.startsWith('验证码') ? '' : '0a3f')
      expect(screen.getByLabelText('新密码')).toHaveValue(pass)
    }
    await act(async () => { fireEvent.click(button('确认')) })
    fireEvent.click(button('返回登录'))
    expect(email()).toHaveValue(mail)
    expect(password()).toHaveValue('')
    fireEvent.click(button('忘记密码'))
    expect(screen.getByLabelText('新密码')).toHaveValue('')
    expect(screen.getByLabelText('验证码')).toHaveValue('')
  })
})

describe('获取邮箱验证码', () => {
  it.each(['注册', '忘记密码'])('%s 只发送合法邮箱，获取期间倒计时，修改邮箱清除原码', async entry => {
    const { client } = setup()
    vi.useFakeTimers()
    try {
      fireEvent.click(button(entry))
      for (const value of ['', 'bad', 'a..b@x.y', 'a@b.-c', 'a@b.c,d@e.f', 'a'.repeat(65) + '@x.y']) {
        fireEvent.change(email(), { target: { value } })
        fireEvent.click(button('获取'))
        expect(screen.getByRole('alert')).toHaveTextContent('邮箱')
        expect(button('获取')).toBeEnabled()
      }
      expect(client.requestCode).not.toHaveBeenCalled()
      fireEvent.change(email(), { target: { value: ' test+1@example.invalid ' } })
      await act(async () => { fireEvent.click(button('获取')) })
      expect(client.requestCode).toHaveBeenCalledWith('test+1@example.invalid', expect.any(AbortSignal))
      expect(screen.getByRole('status')).toHaveTextContent('验证码已发送到邮箱，请注意查收')
      expect(button('10')).toBeDisabled()
      fireEvent.click(button('10'))
      act(() => vi.advanceTimersByTime(9999))
      expect(button('1')).toBeDisabled()
      act(() => vi.advanceTimersByTime(1))
      expect(button('获取')).toBeEnabled()
      expect(client.requestCode).toHaveBeenCalledOnce()
      fireEvent.change(screen.getByLabelText('验证码'), { target: { value: '0001' } })
      fireEvent.change(email(), { target: { value: 'other@example.invalid' } })
      expect(screen.getByLabelText('验证码')).toHaveValue('')
      expect(screen.queryByRole('status')).not.toBeInTheDocument()
      expect(client.login).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('忘记密码页按回车仍获取验证码，不提交注册', async () => {
    const { user, client } = setup()
    await user.click(button('忘记密码'))
    await user.type(email(), 'reset@example.invalid{Enter}')
    expect(client.requestCode).toHaveBeenCalledOnce()
    expect(client.resetPassword).not.toHaveBeenCalled()
    expect(client.register).not.toHaveBeenCalled()
  })

  it('请求未完成时不能重复发送，返回登录中断请求并清空口令，迟到结果不影响另一页', async () => {
    const { user, client } = setup()
    const pending = deferred<'sent'>()
    client.requestCode.mockReturnValueOnce(pending.promise)
    fireEvent.change(email(), { target: { value: 'mail@example.invalid' } })
    fireEvent.change(password(), { target: { value: 'temporary' } })
    await user.click(button('注册'))
    await user.click(button('获取'))
    const signal = client.requestCode.mock.calls[0][1]
    expect(email()).toBeDisabled()
    await user.click(button('返回登录'))
    expect(signal.aborted).toBe(true)
    expect(password()).toHaveValue('')
    await user.click(button('忘记密码'))
    await act(async () => pending.resolve('sent'))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(button('获取')).toBeEnabled()
  })

  it('投递失败只给出通用提示，冷却后可重试并处理服务端限频', async () => {
    const { client } = setup()
    client.requestCode.mockRejectedValueOnce(new Error('内部异常')).mockResolvedValueOnce('cooldown')
    vi.useFakeTimers()
    try {
      fireEvent.click(button('忘记密码'))
      fireEvent.change(email(), { target: { value: 'test@example.invalid' } })
      await act(async () => { fireEvent.click(button('获取')) })
      expect(screen.getByRole('alert')).toHaveTextContent('验证码获取失败')
      expect(screen.queryByText('内部异常')).not.toBeInTheDocument()
      act(() => vi.advanceTimersByTime(10000))
      await act(async () => { fireEvent.click(button('获取')) })
      expect(screen.getByRole('alert')).toHaveTextContent('请稍后再试')
      expect(button('10')).toBeDisabled()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('分批显示聊天记录', () => {
  const records = (count: number) => Array.from({ length: count }, (_, index) => ({
    id: (index + 1) * 2, text: '第' + (index + 1) + '条', time: '09:30', mine: false,
  }))
  const texts = (log: HTMLElement) => Array.from(log.querySelectorAll('p'), el => el.textContent)
  const scroll = (log: HTMLElement, top: number) => fireEvent.scroll(log, { target: { scrollTop: top } })
  function layout(log: HTMLElement) {
    Object.defineProperties(log, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => log.children.length * 75 },
    })
  }

  it.each([0, 19, 20, 21, 45])('打开 %i 条记录时从最近 20 条开始，只有滚到顶部才补一批', async count => {
    const { conversations, enter } = setup()
    const messages = records(count)
    conversations.mockResolvedValue([{ ...threads[0], messages }])
    await enter()
    const log = await screen.findByRole('log')
    layout(log)
    const expected = messages.map(m => m.text)
    expect(texts(log)).toEqual(expected.slice(-20))
    scroll(log, 10)
    expect(texts(log)).toEqual(expected.slice(-20))
    scroll(log, 0)
    expect(texts(log)).toEqual(expected.slice(-40))
    scroll(log, 0)
    expect(texts(log)).toEqual(expected)
    scroll(log, 0)
    expect(texts(log)).toEqual(expected)
  })

  it('整批不足一屏时向上滚轮仍能查看更早消息', async () => {
    const { conversations, enter } = setup()
    conversations.mockResolvedValue([{ ...threads[0], messages: records(21) }])
    await enter()
    const log = await screen.findByRole('log')
    Object.defineProperties(log, { clientHeight: { value: 1600 }, scrollHeight: { value: 1600 } })
    fireEvent.wheel(log, { deltaY: 80 })
    expect(log.children).toHaveLength(20)
    fireEvent.wheel(log, { deltaY: -80 })
    expect(texts(log)).toEqual(records(21).map(m => m.text))
  })

  it('前插保留原气泡的位置，切换私聊后按最近 20 条重新打开', async () => {
    const { conversations, enter, user } = setup()
    conversations.mockResolvedValue([{ ...threads[0], messages: records(45) }, threads[1]])
    await enter()
    const log = await screen.findByRole('log')
    layout(log)
    const first = log.children[0] as HTMLElement
    vi.spyOn(first, 'getBoundingClientRect').mockImplementation(() => ({
      top: Array.from(log.children).indexOf(first) * 75 - log.scrollTop,
    } as DOMRect))
    scroll(log, 0)
    expect(log.scrollTop).toBe(1500)
    expect(log.children[20]).toBe(first)
    expect(first.getBoundingClientRect().top).toBe(0)
    await user.click(button(/Lin/))
    expect(texts(screen.getByRole('log'))).toEqual(['早上好'])
    await user.click(button(/朋友甲/))
    expect(texts(screen.getByRole('log'))).toEqual(records(45).slice(-20).map(m => m.text))
  })

  it('未确认的气泡始终保留，不占 20 条已确认记录的名额', async () => {
    const { conversations, enter } = setup()
    const messages: Conversation['messages'][number][] = records(21)
    messages.unshift({ id: 'pending', text: '重发这条', time: '', mine: true, state: 'timeout' })
    messages.push({ id: 'upload', text: '', time: '', mine: true, state: 'sending',
      file: { id: 'upload', name: '记录.bin', size: 128 } })
    conversations.mockResolvedValue([{ ...threads[0], messages }])
    await enter()
    const log = await screen.findByRole('log')
    expect(log.children).toHaveLength(22)
    expect(texts(log)).toEqual(['重发这条', ...records(21).slice(-20).map(m => m.text)])
    expect(log).toHaveTextContent('记录.bin')
    expect(log).toHaveTextContent('发送中')
    expect(log).toHaveTextContent('确认超时')
  })

  it('已经滚到顶部但浏览器尚未派发 scroll 时，迟到的会话更新不能拉回底部', async () => {
    const { enter, enableChat } = setup()
    const { chat } = enableChat()
    // 用新会话号，避免重连复用测试初始会话的空缓存。
    chat.initialize([{ ...threads[0], id: 32, messages: records(45), latestId: 90 }])
    await enter()
    const log = await screen.findByRole('log')
    expect(log.children).toHaveLength(20)
    layout(log)
    act(() => chat.updatePeer({ ...threads[0].peer, relation: 'checking' }))
    expect(log.scrollTop).toBe(1100)
    log.scrollTop = 0
    act(() => chat.updatePeer({ ...threads[0].peer, relation: 'active' }))
    expect(log.scrollTop).toBe(0)
    fireEvent.scroll(log)
    expect(log.children).toHaveLength(40)
  })

  it('重连检查好友关系的提示出现和消失时，保持底部或原来的阅读位置', async () => {
    const { enter, enableChat } = setup()
    const { chat } = enableChat()
    chat.initialize([{ ...threads[0], id: 32, messages: records(21), latestId: 42 }])
    await enter()
    const log = await screen.findByRole('log')
    expect(log.children).toHaveLength(20)
    let height = 400
    let top = 1100
    Object.defineProperties(log, {
      clientHeight: { get: () => height },
      scrollHeight: { value: 1500 },
      scrollTop: { get: () => top, set: (n: number) => { top = Math.min(n, 1500 - height) } },
    })
    height = 370
    act(() => chat.updatePeer({ ...threads[0].peer, relation: 'checking' }))
    expect(log.scrollTop).toBe(1130)
    fireEvent.scroll(log)
    height = 400
    act(() => chat.updatePeer({ ...threads[0].peer, relation: 'active' }))
    expect(log.scrollTop).toBe(1100)
    scroll(log, 150)
    height = 370
    act(() => chat.updatePeer({ ...threads[0].peer, relation: 'checking' }))
    expect(log.scrollTop).toBe(150)
  })

  it('离开底部后推送只追加，不丢掉正在阅读的记录，回到底部才同步已读', async () => {
    const { enter, enableChat } = setup()
    const row = { thread_id: 30, sender: 1, msg_content: '刚收到', msg_id: 91, chat_time: '2000-01-01 09:40:00' }
    const query = vi.fn()
    const loaded = records(45)
    for (let i = 0; i < loaded.length; i += 10) {
      const page = loaded.slice(i, i + 10)
      query.mockResolvedValueOnce({ error: 0, thread_id: 30, load_more: i + 10 < loaded.length,
        last_message_id: page.at(-1)!.id, chat_datas: page.map(m => ({ ...row, msg_id: m.id, msg_content: m.text })) })
    }
    query.mockResolvedValueOnce({ error: 0, thread_id: 30, load_more: false, last_message_id: 91, chat_datas: [row] })
      .mockResolvedValueOnce({ error: 0, uid: 7, thread_id: 30, last_read_message_id: 91 })
    const { chat } = enableChat(query)
    chat.initialize([{ ...threads[0], latestId: 90, hasHistory: true, unread: 0 }])
    await enter()
    const log = await screen.findByRole('log')
    await within(log).findByText('第45条')
    layout(log)
    scroll(log, 180)
    const first = log.firstElementChild
    await act(async () => chat.receive(1019, { error: 0, thread_id: 30, fromuid: 1, touid: 7,
      chat_datas: [{ message_id: 91, content: row.msg_content, chat_time: row.chat_time, status: 2 }] }))
    expect(log.firstElementChild).toBe(first)
    expect(log.scrollTop).toBe(180)
    expect(log.children).toHaveLength(21)
    expect(button(/朋友甲/)).toHaveTextContent('刚收到')
    expect(query).toHaveBeenCalledTimes(5)
    expect(screen.getByLabelText('1 条未读')).toBeInTheDocument()
    expectTotal(1)
    scroll(log, log.scrollHeight - log.clientHeight)
    await waitFor(() => expect(query).toHaveBeenCalledTimes(7))
    expect(query.mock.calls.slice(5)).toEqual([
      [1029, { thread_id: 30, message_id: 90 }],
      [1039, { uid: 7, thread_id: 30, last_read_message_id: 91 }],
    ])
    expect(within(log).getAllByText('刚收到')).toHaveLength(1)
    expectTotal(0)
    expect(screen.queryByLabelText('1 条未读')).not.toBeInTheDocument()
  })
})

describe('会话未读总数', () => {
  it('汇总全部会话，筛选、切换列表和重复推送不改变计数，申请单独显示', async () => {
    const { enter, user, client, session } = setup()
    const active = session()
    const chat = new TextChat(account.id, vi.fn(), active.closed)
    chat.initialize([{ ...threads[0], unread: 2, latestId: 90 }, { ...threads[1], unread: 3 }])
    const applications: ApplicationList = { state: 'ready', entries: [
      { sender: { id: 11, name: '十一号' }, message: '你好', added: false },
    ] }
    active.applications = { current: () => applications, subscribe: () => () => {}, retry: vi.fn() }
    client.login.mockResolvedValueOnce({ ...active, messaging: chat })
    await enter()
    await screen.findByRole('log')
    expectTotal(5)
    await user.type(screen.getByLabelText('搜索会话'), 'Lin')
    expect(screen.queryByRole('button', { name: /朋友甲/ })).not.toBeInTheDocument()
    expectTotal(5)
    await user.click(button('联系人'))
    expectTotal(5)
    const push = (message_id: number) => chat.receive(1019, { error: 0, thread_id: 30, fromuid: 1, touid: 7,
      chat_datas: [{ message_id, content: '新消息', status: 2, chat_time: '2000-01-01 09:40:00' }] })
    act(() => { push(90); push(91); push(91) })
    expectTotal(6)
    expect(within(button('联系人')).getByLabelText('1 条待处理好友申请')).toBeVisible()
    await user.click(button('会话'))
    expect(screen.getAllByLabelText('3 条未读')).toHaveLength(2)
    expectTotal(6)
  })

  it('超过 99 只缩写显示值，删除后扣除该会话的实际未读数', async () => {
    const { enter, enableChat } = setup()
    const { chat } = enableChat()
    await enter()
    await screen.findByRole('log')
    expectTotal(0)
    for (const [first, second] of [[9, 0], [9, 1], [98, 1], [98, 2], [105, 2]]) {
      act(() => { chat.initialize([{ ...threads[0], unread: first }, { ...threads[1], unread: second }]) })
      expectTotal(first + second)
    }
    act(() => chat.removePeer(1))
    expectTotal(2)
    act(() => chat.removePeer(3))
    expectTotal(0)
  })

  it('重连前保留原数，按新快照校准，退出后不会带到下次登录', async () => {
    const { enter, enableChat, user } = setup()
    const { chat } = enableChat()
    chat.initialize([{ ...threads[0], unread: 4 }, { ...threads[1], unread: 2 }])
    await enter()
    await screen.findByRole('log')
    act(() => chat.suspend())
    expectTotal(6)
    act(() => { chat.initialize([{ ...threads[1], unread: 1 }]) })
    expectTotal(1)
    await user.click(button('账号设置'))
    await user.click(button('退出登录'))
    expect(screen.queryByRole('button', { name: '会话' })).not.toBeInTheDocument()
    await enter()
    await screen.findByRole('log')
    expectTotal(0)
  })

  it('已读确认期间收到新消息，只扣除确认范围内的未读', async () => {
    const { enter, enableChat, user } = setup()
    const mark = deferred<Record<string, unknown>>()
    const query = vi.fn().mockResolvedValueOnce({
      error: 0, thread_id: 30, last_message_id: 91, load_more: false,
      chat_datas: [{ thread_id: 30, msg_id: 91, sender: 1, msg_content: '先到', chat_time: '2000-01-01 09:40:00' }],
    }).mockReturnValueOnce(mark.promise)
    const { chat } = enableChat(query)
    chat.initialize([{ ...threads[0], unread: 1, latestId: 91 }, { ...threads[1], unread: 3 }])
    await enter()
    const read = { uid: 7, thread_id: 30, last_read_message_id: 91 }
    await waitFor(() => expect(query).toHaveBeenCalledWith(1039, read))
    expectTotal(4)
    await user.click(button('联系人'))
    act(() => chat.receive(1019, { error: 0, thread_id: 30, fromuid: 1, touid: 7,
      chat_datas: [{ message_id: 92, content: '后到', status: 2, chat_time: '2000-01-01 09:41:00' }] }))
    expectTotal(5)
    await act(async () => mark.resolve({ error: 0, ...read }))
    expectTotal(4)
    expect(query).toHaveBeenCalledTimes(2)
  })
})

describe('发送与接收', () => {
  it('重连期间可编辑草稿但不能发送，恢复连接后可以继续发送或退出', async () => {
    const { enter, user, enableChat } = setup()
    let online = true
    const listeners = new Set<() => void>()
    const { write } = enableChat(undefined, {
      online: () => online,
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    })
    function change(value: boolean) {
      online = value
      act(() => listeners.forEach(listener => listener()))
    }
    await enter()
    await screen.findByRole('log')
    await user.type(draft(), '草稿')
    change(false)
    expect(screen.getByRole('status')).toHaveTextContent('正在重连')
    expect(button('发送消息')).toBeDisabled()
    await user.type(draft(), '还在{Enter}')
    expect(write).not.toHaveBeenCalled()
    change(true)
    expect(screen.getByText('已连接')).toBeVisible()
    expect(draft()).toHaveValue('草稿还在')
    await user.click(button('发送消息'))
    expect(write).toHaveBeenCalledOnce()
    change(false)
    await user.click(button('账号设置'))
    await user.click(button('退出登录'))
    expect(listeners.size).toBe(0)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(email()).toHaveValue('')
  })

  it('窄屏冷启动只展示会话预览，打开后从零补历史，旧页不覆盖末条', async () => {
    const media = Object.assign(new EventTarget(), { matches: true })
    vi.stubGlobal('matchMedia', () => media)
    try {
      const { enter, user, enableChat } = setup()
      const end = deferred<Record<string, unknown>>()
      const query = vi.fn().mockResolvedValueOnce({
        error: 0, thread_id: 30, last_message_id: 41, load_more: true,
        chat_datas: [{ thread_id: 30, msg_id: 41, sender: 1, msg_content: '早', chat_time: '2000-01-01 09:00:00' }],
      }).mockReturnValueOnce(end.promise).mockResolvedValueOnce({
        error: 0, uid: 7, thread_id: 30, last_read_message_id: 42,
      })
      const { chat } = enableChat(query)
      chat.initialize([
        { ...threads[0], latestId: 42, hasHistory: true, unread: 1, preview: { id: 42, text: '好 🌙', time: '09:20' } },
        { ...threads[1], latestId: 43, hasHistory: true, messages: [], unread: 2,
          preview: { id: 43, file: { name: '记录.bin' }, text: '', time: '09:21' } },
        { id: 32, peer: { id: 5, name: '朋友乙' }, messages: [] },
      ])
      await enter()
      expect(await screen.findByRole('button', { name: /朋友甲/ })).toHaveTextContent('好 🌙09:20')
      expect(button(/Lin/)).toHaveTextContent('［文件］记录.bin09:21')
      expect(button(/朋友乙/)).toHaveTextContent('暂无消息')
      expect(query).not.toHaveBeenCalled()
      await user.click(button(/朋友甲/))
      expect(screen.getByRole('log')).toHaveTextContent('早')
      expect(screen.getByRole('log')).not.toHaveTextContent('好 🌙')
      expect(button(/朋友甲/)).toHaveTextContent('好 🌙09:20')
      expect(query.mock.calls).toEqual([
        [1029, { thread_id: 30, message_id: 0 }], [1029, { thread_id: 30, message_id: 41 }],
      ])
      await act(async () => end.resolve({
        error: 0, thread_id: 30, last_message_id: 42, load_more: false,
        chat_datas: [{ thread_id: 30, msg_id: 42, sender: 1, msg_content: '好 🌙', chat_time: '2000-01-01 09:20:00' }],
      }))
      expect(within(screen.getByRole('log')).getAllByText('好 🌙')).toHaveLength(1)
      expect(query).toHaveBeenLastCalledWith(1039, { uid: 7, thread_id: 30, last_read_message_id: 42 })
      expect(screen.getByLabelText('2 条未读')).toBeInTheDocument()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('草稿优先于预览，重连后新预览覆盖旧缓存，迟到推送不会让内容倒退', async () => {
    const { enter, user, enableChat } = setup()
    const { chat } = enableChat()
    const snapshot = (id: number, text: string) => [
      { ...threads[0], latestId: id, hasHistory: true, unread: 1, preview: { id, text, time: '09:20' } },
      threads[1],
    ]
    const push = (message_id: number, content: string) => chat.receive(1019, {
      error: 0, thread_id: 30, fromuid: 1, touid: 7,
      chat_datas: [{ message_id, content, status: 2, chat_time: '2000-01-01 09:30:00' }],
    })
    chat.initialize(snapshot(43, '再联系'))
    await enter()
    await screen.findByRole('log')
    act(() => push(41, '迟到'))
    expect(button(/朋友甲/)).toHaveTextContent('再联系09:20')
    await user.type(draft(), '等我')
    await user.click(button(/Lin/))
    act(() => push(44, '明天见'))
    expect(button(/朋友甲/)).toHaveTextContent('［草稿］等我')
    await user.click(button(/朋友甲/))
    await user.clear(draft())
    expect(button(/朋友甲/)).toHaveTextContent('明天见09:30')
    await user.click(button(/Lin/))
    act(() => { chat.suspend(); chat.initialize(snapshot(45, '下周见')); push(44, '明天见') })
    expect(button(/朋友甲/)).toHaveTextContent('下周见09:20')
    expect(screen.getByLabelText('1 条未读')).toBeInTheDocument()
    act(() => push(46, '刚收到'))
    expect(button(/朋友甲/)).toHaveTextContent('刚收到09:30')
  })

  it('窄屏列表和后台页面保留未读，回到可见私聊并确认后清除', async () => {
    const media = Object.assign(new EventTarget(), { matches: true })
    vi.stubGlobal('matchMedia', () => media)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    try {
      const { enter, user, enableChat } = setup()
      const confirmation = deferred<Record<string, unknown>>()
      const query = vi.fn().mockResolvedValueOnce({
        error: 0, thread_id: 30, last_message_id: 41, load_more: false,
        chat_datas: [{ thread_id: 30, msg_id: 41, sender: 1, msg_content: '提醒',
          chat_time: '2000-01-01 09:20:00', unique_id: 0 }],
      }).mockReturnValueOnce(confirmation.promise)
      const { chat } = enableChat(query)
      await enter()
      await screen.findByRole('log')
      act(() => chat.receive(1019, { error: 0, thread_id: 30, fromuid: 1, touid: 7,
        chat_datas: [{ message_id: 41, content: '提醒', chat_time: '2000-01-01 09:20:00', status: 2 }] }))
      expect(screen.getByLabelText('1 条未读')).toBeVisible()
      hidden.mockReturnValue(true)
      fireEvent(document, new Event('visibilitychange'))
      await user.click(button(/朋友甲/))
      expect(query).not.toHaveBeenCalled()
      hidden.mockReturnValue(false)
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
      expect(query.mock.calls).toEqual([
        [1029, { thread_id: 30, message_id: 0 }],
        [1039, { uid: 7, thread_id: 30, last_read_message_id: 41 }],
      ])
      expect(screen.getByLabelText('1 条未读')).toBeVisible()
      await act(async () => confirmation.resolve({ error: 0, ...query.mock.calls[1][1] }))
      expect(screen.queryByLabelText('1 条未读')).not.toBeInTheDocument()
      expect(within(screen.getByRole('log')).getAllByText('提醒')).toHaveLength(1)
    } finally {
      hidden.mockRestore()
      vi.unstubAllGlobals()
    }
  })

  it('历史和已读同步失败时分别提示，重试从已完成的分页继续', async () => {
    const { enter, user, enableChat } = setup()
    const confirmation = deferred<Record<string, unknown>>()
    const query = vi.fn().mockResolvedValueOnce({ error: 1013 }).mockResolvedValueOnce({
      error: 0, thread_id: 30, last_message_id: 41, load_more: false,
      chat_datas: [{ thread_id: 30, msg_id: 41, sender: 1, msg_content: '历史文本',
        chat_time: '2000-01-01 09:20:00' }],
    }).mockResolvedValueOnce({ error: 1013 }).mockResolvedValueOnce({
      error: 0, thread_id: 30, last_message_id: 41, load_more: false,
    }).mockReturnValueOnce(confirmation.promise)
    enableChat(query)
    await enter()
    expect(await screen.findByRole('alert')).toHaveTextContent('历史消息加载失败')
    await user.click(button('重新同步'))
    expect(await screen.findByRole('alert')).toHaveTextContent('已读状态更新失败')
    expectTotal(1)
    expect(screen.getByRole('log')).toHaveTextContent('历史文本')
    expect(screen.getByLabelText('1 条未读')).toBeVisible()
    await user.click(button('重新同步'))
    const mark = { uid: 7, thread_id: 30, last_read_message_id: 41 }
    await waitFor(() => expect(query).toHaveBeenNthCalledWith(5, 1039, mark))
    expect(query.mock.calls[3]).toEqual([1029, { thread_id: 30, message_id: 41 }])
    expect(screen.getByLabelText('1 条未读')).toBeVisible()
    await act(async () => confirmation.resolve({ error: 0, ...mark }))
    expectTotal(0)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('1 条未读')).not.toBeInTheDocument()
  })

  it('空白和超长文本不能发送，输入法选词不提交，支持换行、回车和按钮发送', async () => {
    const { user, enter, enableChat } = setup()
    const { write } = enableChat()
    await enter()
    const log = await screen.findByRole('log')
    await user.type(draft(), '  ')
    expect(button('发送消息')).toBeDisabled()
    fireEvent.change(draft(), { target: { value: '好'.repeat(5001) } })
    expect(screen.getByRole('alert')).toHaveTextContent('消息太长')
    expect(button('发送消息')).toBeDisabled()
    await user.clear(draft())
    await user.type(draft(), '第一行{Shift>}{Enter}{/Shift}第二行')
    fireEvent.keyDown(draft(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(draft(), { key: 'Enter', keyCode: 229 })
    expect(write).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    expect(write.mock.calls[0][0].text_array[0].content).toBe('第一行\n第二行')
    expect(draft()).toHaveValue('')
    expect(button('发送消息')).toBeDisabled()
    await user.type(draft(), '下一条')
    await user.click(button('发送消息'))
    expect(write).toHaveBeenCalledTimes(2)
    expect(within(log).getAllByText('发送中…')).toHaveLength(2)
    expect(button(/朋友甲/)).toHaveTextContent('下一条')
    expect(draft()).toHaveFocus()
  })

  it('切换会话后收到推送和确认，各自更新且保留另一会话的草稿', async () => {
    const { user, enter, enableChat } = setup()
    const { chat, write } = enableChat()
    await enter()
    await screen.findByRole('log')
    await user.type(draft(), '你好{Enter}')
    await user.click(button(/Lin/))
    await user.type(draft(), '未发送')
    const sent = write.mock.calls[0][0]
    const data = { message_id: 42, chat_time: '2000-01-01 12:00:00', status: 2 }
    act(() => {
      chat.receive(1018, { ...sent, error: 0, chat_datas: [{ ...data, ...sent.text_array[0] }] })
      chat.receive(1019, { thread_id: 30, fromuid: 1, touid: 7, error: 0,
        chat_datas: [{ ...data, message_id: 43, content: '收到' }] })
    })
    expect(screen.getByRole('log')).not.toHaveTextContent('收到')
    expect(button(/朋友甲/)).toHaveTextContent('收到')
    await user.click(button(/朋友甲/))
    expect(screen.getByRole('log')).toHaveTextContent('已发送')
    expect(screen.getByRole('log')).toHaveTextContent('收到')
    expect(draft()).toHaveValue('')
    await user.click(button(/Lin/))
    expect(draft()).toHaveValue('未发送')
  })

  it('超时后点击重试保留单个气泡和新草稿', async () => {
    const { enter, enableChat } = setup()
    const { write } = enableChat()
    await enter()
    const log = await screen.findByRole('log')
    vi.useFakeTimers()
    try {
      fireEvent.change(draft(), { target: { value: '待确认' } })
      fireEvent.click(button('发送消息'))
      act(() => vi.advanceTimersByTime(15000))
      expect(log).toHaveTextContent('确认超时')
      expect(button(/朋友甲/)).toHaveTextContent('待重试')
      fireEvent.change(draft(), { target: { value: '新草稿' } })
      fireEvent.click(button('重试'))
      expect(write.mock.calls[1]).toEqual(write.mock.calls[0])
      expect(within(log).getAllByText('待确认')).toHaveLength(1)
      expect(log).toHaveTextContent('发送中…')
      expect(screen.queryByRole('button', { name: '重试' })).not.toBeInTheDocument()
      expect(draft()).toHaveValue('新草稿')
      fireEvent.click(button('账号设置'))
      fireEvent.click(button('退出登录'))
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('新的朋友', () => {
  const pending = { sender: { id: 11, name: '十一号', sex: 2 as const, handle: 'demoeleven' }, message: '第一次', added: false }
  const added = { sender: { id: 1, name: '公开名字' }, message: '原申请', added: true }
  async function open(initial: ApplicationList, relation: Account['relation'] = 'inactive') {
    const { client, session, enter, user } = setup()
    const active = session()
    active.contacts = [{ id: 1, name: '朋友甲', relation: 'active' },
      { id: 11, name: '同学', remark: '同学', relation }]
    let data = initial
    const subscribers = new Set<() => void>()
    const retry = vi.fn()
    const approveFriend = vi.fn<NonNullable<Session['approveFriend']>>()
    active.approveFriend = approveFriend
    active.applications = {
      current: () => data, retry,
      subscribe: update => { subscribers.add(update); return () => subscribers.delete(update) },
    }
    client.login.mockResolvedValueOnce(active)
    await enter()
    await user.click(button('联系人'))
    return { user, retry, approveFriend, active, update: (next: ApplicationList) => act(() => {
      data = next
      for (const fn of subscribers) fn()
    }) }
  }

  it('验证窗口预填公开名字，取消不改状态，清空后确认仍使用公开名字', async () => {
    const { user, approveFriend } = await open({ state: 'ready', entries: [pending] })
    await user.click(button('新的朋友'))
    await user.click(button(/十一号.*等待验证/))
    await user.click(button('前往验证'))
    const dialog = screen.getByRole('dialog', { name: '通过好友验证' })
    const input = within(dialog).getByRole('textbox', { name: '备注名' })
    expect(input).toHaveValue('十一号')
    await user.type(input, '临时')
    await user.click(button('取消'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(approveFriend).not.toHaveBeenCalled()
    expect(screen.getAllByLabelText('1 条待处理好友申请')).toHaveLength(2)
    await user.click(button('前往验证'))
    expect(input).toHaveValue('十一号')
    await user.clear(input)
    await user.click(button('确认'))
    expect(approveFriend).toHaveBeenCalledWith(11, '十一号')
  })

  it('失败保留输入，回车重试只提交一次，通过后显示联系人并清空双处角标', async () => {
    const { user, approveFriend, update, active } = await open({ state: 'ready', entries: [pending] })
    const result = deferred<void>()
    approveFriend.mockRejectedValueOnce(new Error()).mockReturnValueOnce(result.promise)
    await user.click(button('新的朋友'))
    await user.click(button(/十一号.*等待验证/))
    await user.click(button('前往验证'))
    const input = screen.getByRole('textbox', { name: '备注名' })
    fireEvent.change(input, { target: { value: ' 同桌　' } })
    await user.click(button('确认'))
    expect(await screen.findByRole('alert')).toHaveTextContent('验证失败')
    expect(input).toHaveValue(' 同桌　')
    await user.click(input)
    await user.keyboard('{Enter}{Enter}')
    expect(button('验证中…')).toBeDisabled()
    expect(button('取消')).toBeDisabled()
    expect(approveFriend).toHaveBeenCalledTimes(2)
    expect(approveFriend).toHaveBeenLastCalledWith(11, '同桌')
    expect(screen.getAllByLabelText('1 条待处理好友申请')).toHaveLength(2)
    active.contacts = [{ ...pending.sender, name: '同桌', remark: '同桌', relation: 'active' }]
    update({ state: 'ready', entries: [{ ...pending, added: true }] })
    await act(async () => result.resolve())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '同桌' })).toBeVisible()
    expect(button(/同桌.*已添加/)).toBeVisible()
    expect(screen.queryByLabelText(/条待处理好友申请/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '前往验证' })).not.toBeInTheDocument()
  })

  it('缺少公开名字时须手填有效备注，切换申请人不带入旧输入', async () => {
    const stranger = { ...pending, sender: { id: 12, name: 'demo12', publicName: '' } }
    const { user, approveFriend } = await open({ state: 'ready', entries: [pending, stranger] })
    await user.click(button('新的朋友'))
    await user.click(button(/demo12.*等待验证/))
    await user.click(button('前往验证'))
    const input = screen.getByRole('textbox', { name: '备注名' })
    expect(input).toHaveValue('')
    await user.click(button('确认'))
    expect(screen.getByRole('alert')).toHaveTextContent('请填写备注')
    fireEvent.change(input, { target: { value: '好'.repeat(85) + 'a' } })
    await user.click(button('确认'))
    expect(screen.getByRole('alert')).toHaveTextContent('备注不能超过 255 字节')
    await user.click(button('取消'))
    await user.click(button(/十一号.*等待验证/))
    await user.click(button('前往验证'))
    expect(screen.getByRole('textbox', { name: '备注名' })).toHaveValue('十一号')
    expect(approveFriend).not.toHaveBeenCalled()
  })

  it('两组独立折叠，角标只计待处理，查看和更新单向好友申请时保留本方备注', async () => {
    const { user, update } = await open({ state: 'ready', entries: [pending, added] })
    expect(button('新的朋友')).toHaveAttribute('aria-expanded', 'false')
    expect(button('联系人分组')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getAllByLabelText('1 条待处理好友申请')).toHaveLength(2)
    await user.click(button('新的朋友'))
    await user.click(button(/十一号.*等待验证/))
    expect(screen.getByRole('heading', { name: '同学' })).toBeVisible()
    const detail = screen.getByRole('region', { name: '申请详情' })
    for (const value of ['十一号', 'demoeleven', '女', '验证消息', '第一次', '来源', '好友验证', '前往验证']) {
      expect(detail).toHaveTextContent(value)
    }
    expect(screen.queryByRole('button', { name: '发消息' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '更多操作' })).not.toBeInTheDocument()
    update({ state: 'ready', entries: [{ ...pending, message: '第二次' }, added] })
    expect(detail).toHaveTextContent('第二次')
    expect(screen.getAllByLabelText('1 条待处理好友申请')).toHaveLength(2)
    await user.click(button('联系人分组'))
    await user.click(button('联系人分组'))
    await user.click(button(/朋友甲.*已添加/))
    expect(screen.getByRole('heading', { name: '朋友甲' })).toBeVisible()
    expect(button('查看会话')).toBeVisible()
    await user.click(button('新的朋友'))
    expect(screen.queryByText('第二次')).not.toBeInTheDocument()
  })

  it('空列表、加载失败和重试分别显示，已处理的历史没有聊天入口', async () => {
    const { user, retry, update } = await open({ state: 'loading', entries: [] })
    await user.click(button('新的朋友'))
    expect(screen.getByText('正在加载好友申请…')).toBeVisible()
    update({ state: 'error', entries: [] })
    await user.click(button('重新加载好友申请'))
    expect(retry).toHaveBeenCalledOnce()
    update({ state: 'ready', entries: [] })
    expect(screen.getByText('暂无好友申请')).toBeVisible()
    update({ state: 'ready', entries: [{ ...pending, message: '', added: true }] })
    expect(screen.queryByLabelText(/条待处理好友申请/)).not.toBeInTheDocument()
    await user.click(button(/十一号.*已添加/))
    expect(screen.getByRole('region', { name: '申请详情' })).toHaveTextContent('请求添加你为好友')
    expect(screen.queryByRole('button', { name: '发消息' })).not.toBeInTheDocument()
  })

  it.each(['checking', 'error'] as const)('关系核对处于 %s 时不能把单向好友的申请标为已添加', async status => {
    const { user } = await open({ state: 'ready', entries: [pending] }, status)
    await user.click(button('新的朋友'))
    expect(screen.getAllByLabelText('1 条待处理好友申请')).toHaveLength(2)
    await user.click(button(/十一号.*等待验证/))
    expect(screen.getByRole('region', { name: '申请详情' })).toHaveTextContent('第一次')
  })

  it('重连后申请消失时返回联系人列表，窄屏不会停在空白详情页', async () => {
    const { user, update } = await open({ state: 'ready', entries: [pending] })
    await user.click(button('新的朋友'))
    await user.click(button(/十一号.*等待验证/))
    expect(screen.getByRole('main')).toHaveClass('opened')
    update({ state: 'ready', entries: [] })
    expect(screen.getByRole('main')).not.toHaveClass('opened')
    expect(screen.getByText('暂无好友申请')).toBeVisible()
  })

  it('超过 99 时折叠显示角标，搜索与换号不保留申请详情', async () => {
    const entries = Array.from({ length: 100 }, (_, id) => ({ ...pending, sender: { id: 20 + id, name: '样本' + id } }))
    const { user } = await open({ state: 'ready', entries })
    expect(screen.getAllByLabelText('100 条待处理好友申请')[0]).toHaveTextContent('99+')
    await user.click(button('新的朋友'))
    await user.click(button(/样本0.*等待验证/))
    const search = screen.getByLabelText('搜索联系人')
    await user.type(search, '朋友')
    expect(screen.queryByRole('region', { name: '申请详情' })).not.toBeInTheDocument()
    expect(button('朋友甲')).toBeVisible()
    await user.click(button('账号设置'))
    await user.click(button('退出登录'))
    expect(screen.queryByLabelText(/条待处理好友申请/)).not.toBeInTheDocument()
    expect(screen.queryByText('样本0')).not.toBeInTheDocument()
  })
})

describe('在线好友申请通知', () => {
  it('更新提示不打断输入，切换到联系人仍可查看和关闭', async () => {
    const { user, client, enter, session, conversations } = setup()
    const active = session()
    const chat = new TextChat(account.id, vi.fn(), active.closed)
    chat.initialize(threads)
    let current: { sender: Account, message: string } | undefined
    const listeners = new Set<() => void>()
    function show(message?: string) {
      current = message ? { sender: { id: 10, name: 'Ten' }, message } : undefined
      for (const update of listeners) update()
    }
    client.login.mockResolvedValueOnce({ ...active, messaging: chat, friendNotices: {
      current: () => current,
      subscribe: update => { listeners.add(update); return () => listeners.delete(update) },
      dismiss: () => show(),
    } })
    await enter()
    await screen.findByRole('log')
    await user.type(draft(), '草稿')
    act(() => show('我是 Ten'))
    expect(screen.getByLabelText('好友申请通知')).toHaveTextContent('Ten')
    expect(screen.getByText('我是 Ten')).toBeVisible()
    act(() => show('第二次'))
    expect(screen.queryByText('我是 Ten')).not.toBeInTheDocument()
    expect(screen.getByText('第二次')).toBeVisible()
    expect(draft()).toHaveFocus()
    expect(draft()).toHaveValue('草稿')
    expect(conversations).toHaveBeenCalledOnce()
    await user.click(button('联系人'))
    expect(screen.getByText('第二次')).toBeVisible()
    await user.click(button('关闭好友申请通知'))
    expect(screen.queryByLabelText('好友申请通知')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Ten/ })).not.toBeInTheDocument()
    act(() => show('再申请'))
    await user.click(button('账号设置'))
    await user.click(button('退出登录'))
    expect(screen.queryByText('再申请')).not.toBeInTheDocument()
    expect(listeners.size).toBe(0)
  })
})

describe('提交好友申请', () => {
  async function prepare(name = '八号') {
    const { user, enter, client, session } = setup()
    const searchUser = vi.fn<NonNullable<Session['searchUser']>>().mockResolvedValue({
      kind: 'stranger', user: { id: 8, name: name || 'demoeight', publicName: name, handle: 'demoeight' },
    })
    const applyFriend = vi.fn<NonNullable<Session['applyFriend']>>()
    let online = true
    const listeners = new Set<() => void>()
    const connection = {
      online: () => online,
      subscribe(listener: () => void) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
    function changeOnline(value: boolean) {
      online = value
      act(() => listeners.forEach(fn => fn()))
    }
    client.login.mockResolvedValueOnce({ ...session(), searchUser, applyFriend, connection })
    await enter()
    await screen.findByRole('log')
    await user.type(screen.getByLabelText('搜索会话'), 'demoeight{Enter}')
    const dialog = await screen.findByRole('dialog', { name: '申请添加好友' })
    const field = (name: string) => within(dialog).getByRole('textbox', { name })
    return { user, applyFriend, changeOnline, message: field('验证消息'), remark: field('备注名') }
  }

  it('申请人停留在搜索结果时，在线通过后更新状态并保留搜索词', async () => {
    const { user, enter, client, session } = setup()
    const current = session()
    const chat = new TextChat(7, vi.fn(), current.closed)
    chat.initialize(threads)
    const person = { id: 8, name: '八号', handle: 'demoeight' }
    current.messaging = chat
    current.searchUser = async () => ({ kind: 'stranger', user: person })
    current.applyFriend = async () => 'sent'
    client.login.mockResolvedValueOnce(current)
    await enter()
    await screen.findByRole('log')
    const query = screen.getByLabelText('搜索会话')
    await user.type(query, 'demoeight{Enter}')
    await user.click(await screen.findByRole('button', { name: '确认' }))
    expect(await screen.findByText('好友申请已发送')).toBeVisible()
    act(() => {
      const peer = { ...person, name: '队友', relation: 'active' as const }
      current.contacts = [...current.contacts, peer]
      chat.updatePeer(peer)
    })
    expect(screen.getByText('你们已经是好友')).toBeVisible()
    expect(screen.queryByText('好友申请已发送')).not.toBeInTheDocument()
    expect(query).toHaveValue('demoeight')
  })

  it('查到陌生人后预填两项，取消不提交，重新打开并清空时沿用默认值', async () => {
    const { user, applyFriend, message, remark } = await prepare()
    expect(message).toHaveValue('我是 测试用户')
    expect(remark).toHaveValue('八号')
    await user.type(remark, '临时')
    await user.click(button('取消'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(applyFriend).not.toHaveBeenCalled()
    await user.click(button('添加好友'))
    expect(remark).toHaveValue('八号')
    await user.clear(message)
    await user.clear(remark)
    applyFriend.mockResolvedValueOnce('sent')
    await user.click(button('确认'))
    expect(applyFriend).toHaveBeenCalledWith(8, '我是 测试用户', '八号')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByText('好友申请已发送')).toBeVisible()
  })

  it('没有公开名字时要求填写备注并验证两个字段的字节数', async () => {
    const { user, applyFriend, message, remark } = await prepare('')
    expect(remark).toHaveValue('')
    await user.click(button('确认'))
    expect(screen.getByRole('alert')).toHaveTextContent('请填写备注')
    for (const [input, label] of [[remark, '备注'], [message, '验证消息']] as const) {
      fireEvent.change(input, { target: { value: '好'.repeat(85) + 'a' } })
      await user.click(button('确认'))
      expect(screen.getByRole('alert')).toHaveTextContent(label + '不能超过 255 字节')
      fireEvent.change(input, { target: { value: '好'.repeat(85) } })
    }
    expect(applyFriend).not.toHaveBeenCalled()
  })

  it('等待应答时禁用按钮，失败保留输入，按回车重试后才显示成功', async () => {
    const { user, applyFriend, message, remark } = await prepare()
    const pending = deferred<'sent'>()
    applyFriend.mockRejectedValueOnce(new Error()).mockReturnValueOnce(pending.promise)
    fireEvent.change(message, { target: { value: '　你好 🌙 ' } })
    fireEvent.change(remark, { target: { value: ' 同桌 ' } })
    await user.click(button('确认'))
    expect(await screen.findByRole('alert')).toHaveTextContent('申请发送失败')
    expect(message).toHaveValue('　你好 🌙 ')
    expect(remark).toHaveValue(' 同桌 ')
    await user.click(message)
    await user.keyboard('{Enter}{Enter}')
    expect(button('发送中…')).toBeDisabled()
    expect(button('取消')).toBeDisabled()
    expect(applyFriend).toHaveBeenCalledTimes(2)
    expect(applyFriend).toHaveBeenLastCalledWith(8, '你好 🌙', '同桌')
    expect(screen.queryByText('好友申请已发送')).not.toBeInTheDocument()
    await act(async () => pending.resolve('sent'))
    expect(screen.getByText('好友申请已发送')).toBeVisible()
  })

  it('断线保留填写内容，重连后手动提交才提示已是好友', async () => {
    const { user, applyFriend, changeOnline, message } = await prepare()
    await user.type(message, '新内容')
    changeOnline(false)
    expect(button('确认')).toBeDisabled()
    changeOnline(true)
    expect(applyFriend).not.toHaveBeenCalled()
    expect(message).toHaveValue('我是 测试用户新内容')
    applyFriend.mockResolvedValueOnce('friends')
    await user.click(button('确认'))
    expect(screen.getByText('你们已经是好友')).toBeVisible()
    expect(screen.queryByText('还不是好友')).not.toBeInTheDocument()
    expect(screen.queryByText('好友申请已发送')).not.toBeInTheDocument()
  })
})

describe('单方删除后重新申请', () => {
  async function prepare(publicName = '七号') {
    const { client, enter, user, session } = setup()
    const current = session()
    const peer: Account = { id: 1, name: '老同学', publicName, remark: '老同学', relation: 'inactive' }
    const chat = new TextChat(account.id, vi.fn(), current.closed)
    chat.initialize([{ ...threads[0], peer }])
    current.messaging = chat
    current.contacts = [peer, { id: 2, name: '旧邻居', publicName: '八号', relation: 'inactive' }]
    const applyFriend = vi.fn<NonNullable<Session['applyFriend']>>()
    const refreshFriend = vi.fn<NonNullable<Session['refreshFriend']>>().mockResolvedValue(false)
    current.applyFriend = applyFriend
    current.refreshFriend = refreshFriend
    current.updateRemark = vi.fn()
    current.openChat = vi.fn()
    client.login.mockResolvedValueOnce(current)
    await enter()
    await user.click(button('联系人'))
    await user.click(button('联系人分组'))
    function update(relation: Account['relation'], name = peer.name) {
      act(() => {
        const changed = { ...peer, name, remark: name, relation }
        current.contacts = [changed, current.contacts[1]]
        chat.updatePeer(changed)
      })
    }
    return { user, applyFriend, refreshFriend, update }
  }

  const action = '重新添加到通讯录'
  it('失效资料只显示重新添加入口，手动打开按公开名字预填，取消不提交', async () => {
    const { user, applyFriend } = await prepare()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '老同学' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /发消息|语音聊天|视频聊天|更多操作/ })).not.toBeInTheDocument()
    await user.click(button(action))
    expect(screen.getByLabelText('验证消息')).toHaveValue('我是 测试用户')
    const remark = screen.getByLabelText('备注名')
    expect(remark).toHaveValue('七号')
    await user.type(remark, '临时')
    await user.click(button('取消'))
    expect(applyFriend).not.toHaveBeenCalled()
    await user.click(button(action))
    expect(remark).toHaveValue('七号')
  })

  it('没有公开名字时不使用旧备注，失败保留输入，成功后等对方通过才恢复聊天', async () => {
    const { user, applyFriend, update } = await prepare('')
    await user.click(button(action))
    const remark = screen.getByLabelText('备注名')
    expect(remark).toHaveValue('')
    await user.click(button('确认'))
    expect(within(screen.getByRole('dialog')).getByText('请填写备注')).toBeVisible()
    expect(applyFriend).not.toHaveBeenCalled()
    applyFriend.mockRejectedValueOnce(new Error()).mockResolvedValueOnce('sent')
    await user.type(remark, '搭档')
    await user.click(button('确认'))
    expect(await screen.findByText('申请发送失败，请重试')).toBeVisible()
    expect(remark).toHaveValue('搭档')
    await user.click(button('确认'))
    expect(applyFriend).toHaveBeenLastCalledWith(1, '我是 测试用户', '搭档')
    expect(await screen.findByText('好友申请已发送')).toBeVisible()
    expect(screen.getByRole('heading', { name: '老同学' })).toBeVisible()
    expect(screen.queryByRole('button', { name: '发消息' })).not.toBeInTheDocument()
    update('active', '搭档')
    expect(screen.getByRole('heading', { name: '搭档' })).toBeVisible()
    expect(button('发消息')).toBeEnabled()
    expect(screen.queryByText('好友申请已发送')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: action })).not.toBeInTheDocument()
  })

  it('核对中和查询失败都不提供重新添加，切换联系人不沿用上一人的发送结果', async () => {
    const { user, applyFriend, update } = await prepare()
    for (const relation of ['checking', 'error'] as const) {
      update(relation)
      expect(screen.queryByRole('button', { name: action })).not.toBeInTheDocument()
    }
    update('inactive')
    applyFriend.mockResolvedValueOnce('sent')
    await user.click(button(action))
    await user.click(button('确认'))
    await screen.findByText('好友申请已发送')
    await user.click(button(/旧邻居/))
    expect(screen.queryByText('好友申请已发送')).not.toBeInTheDocument()
    await user.click(button(action))
    expect(screen.getByLabelText('备注名')).toHaveValue('八号')
  })

  it('回到页面重新核对期间保留表单，关系恢复后关闭未提交的申请', async () => {
    const { user, applyFriend, update } = await prepare()
    await user.click(button(action))
    await user.type(screen.getByLabelText('验证消息'), '，再联系')
    update('checking')
    expect(button('确认')).toBeDisabled()
    update('inactive')
    expect(button('确认')).toBeEnabled()
    expect(screen.getByLabelText('验证消息')).toHaveValue('我是 测试用户，再联系')
    update('active')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(button('发消息')).toBeEnabled()
    expect(applyFriend).not.toHaveBeenCalled()
  })

  it('提交时对方已经通过则重新核对关系，不显示发送成功', async () => {
    const { user, applyFriend, refreshFriend } = await prepare()
    applyFriend.mockResolvedValueOnce('friends')
    await user.click(button(action))
    refreshFriend.mockClear()
    await user.click(button('确认'))
    expect(refreshFriend).toHaveBeenCalledWith(1)
    expect(screen.queryByText('好友申请已发送')).not.toBeInTheDocument()
  })
})

describe('查找用户', () => {
  async function prepare() {
    const { user, enter, session, client } = setup()
    const searchUser = vi.fn<NonNullable<Session['searchUser']>>()
    const openChat = vi.fn<NonNullable<Session['openChat']>>().mockResolvedValue(31)
    client.login.mockResolvedValueOnce({ ...session(), searchUser, openChat })
    await enter()
    await screen.findByRole('log')
    const field = screen.getByLabelText('搜索会话')
    const lookup = () => user.click(button('查找 LightChat ID'))
    return { user, searchUser, openChat, field, lookup }
  }

  it('输入只过滤本地，点击查找或按回车才搜索，命中好友后清空搜索进入私聊', async () => {
    const { user, field, lookup, searchUser, openChat } = await prepare()
    searchUser.mockResolvedValueOnce({ kind: 'self' }).mockResolvedValueOnce({ kind: 'friend', id: 3 })
    await user.type(field, 'lin')
    expect(button(/Lin/)).toBeVisible()
    expect(screen.queryByRole('button', { name: /朋友甲/ })).not.toBeInTheDocument()
    expect(searchUser).not.toHaveBeenCalled()
    await lookup()
    expect(await screen.findByText('不能添加自己')).toBeVisible()
    expect(openChat).not.toHaveBeenCalled()
    await user.clear(field)
    await user.type(field, ' 003 {Enter}')
    expect(searchUser).toHaveBeenLastCalledWith('003')
    expect(openChat).toHaveBeenCalledWith(3)
    expect(field).toHaveValue('')
    expect(screen.getByRole('heading', { name: 'Lin' })).toBeVisible()
  })

  it('联系人中显示未找到或陌生人，空白和输入法回车不发请求，Esc 清空', async () => {
    const { user, lookup, searchUser, openChat } = await prepare()
    await user.click(button('联系人'))
    const input = screen.getByLabelText('搜索联系人')
    await user.type(input, '  {Enter}')
    await user.type(input, 'nobody')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(searchUser).not.toHaveBeenCalled()
    searchUser.mockResolvedValueOnce({ kind: 'missing' }).mockResolvedValueOnce({
      kind: 'stranger', user: { id: 11, name: '十一号', handle: '00000008' },
    })
    await lookup()
    expect(await screen.findByText('无法找到该用户')).toBeVisible()
    await user.clear(input)
    await user.type(input, '00000008{Enter}')
    expect(screen.getByText('十一号')).toBeVisible()
    expect(screen.getByText('LightChat ID 00000008')).toBeVisible()
    expect(screen.queryByText('没有匹配的联系人')).not.toBeInTheDocument()
    expect(screen.queryByText('无法找到该用户')).not.toBeInTheDocument()
    expect(openChat).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(input).toHaveValue('')
    expect(screen.queryByText('十一号')).not.toBeInTheDocument()
  })

  it('等待中不能重复提交，改词后旧结果不触发跳转也不覆盖新的查找', async () => {
    const { user, field, searchUser, openChat } = await prepare()
    const old = deferred<{ kind: 'friend', id: number }>()
    searchUser.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ kind: 'missing' })
    await user.type(field, '3{Enter}{Enter}')
    expect(searchUser).toHaveBeenCalledTimes(1)
    await user.type(field, '9{Enter}')
    await act(async () => old.resolve({ kind: 'friend', id: 3 }))
    expect(openChat).not.toHaveBeenCalled()
    expect(screen.getByText('无法找到该用户')).toBeVisible()
    expect(field).toHaveValue('39')
  })

  it('清空后再次输入同一个编号也不接受上次的结果', async () => {
    const { user, field, searchUser, openChat } = await prepare()
    const old = deferred<{ kind: 'friend', id: number }>()
    searchUser.mockReturnValueOnce(old.promise)
    await user.type(field, '3{Enter}')
    await user.click(button('清空搜索'))
    await user.type(field, '3')
    await act(async () => old.resolve({ kind: 'friend', id: 3 }))
    expect(openChat).not.toHaveBeenCalled()
    expect(button('查找 LightChat ID')).toBeEnabled()
    expect(field).toHaveValue('3')
  })

  it('查找和打开会话失败均可重试，切换列表后忽略迟到的建聊结果', async () => {
    const { user, field, lookup, searchUser, openChat } = await prepare()
    const pending = deferred<number>()
    searchUser.mockRejectedValueOnce(new Error()).mockResolvedValue({ kind: 'friend', id: 3 })
    openChat.mockRejectedValueOnce(new Error()).mockReturnValueOnce(pending.promise)
    await user.type(field, '3{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('查找失败')
    await lookup()
    expect(await screen.findByRole('alert')).toHaveTextContent('无法打开会话')
    await lookup()
    await user.click(button('联系人'))
    await act(async () => pending.resolve(31))
    expect(screen.getByLabelText('搜索联系人')).toHaveValue('')
    expect(screen.queryByRole('log')).not.toBeInTheDocument()
  })

  it('离线演示保留本地过滤，不提供远程查找', async () => {
    const { user } = setup()
    await user.click(button('体验离线演示'))
    await user.type(screen.getByLabelText('搜索会话'), '苏晴{Enter}')
    expect(button(/苏晴/)).toBeVisible()
    expect(screen.queryByRole('button', { name: '查找 LightChat ID' })).not.toBeInTheDocument()
  })
})

describe('联系人资料', () => {
  it('显示备注、公开名字、性别和 ID，刷新资料后仍按备注进入私聊', async () => {
    const { client, session, enter, user } = setup()
    const current = session()
    const peer = { id: 1, name: '朋友甲', remark: '朋友甲', publicName: '八号', sex: 2 as const, handle: 'demoeight' }
    const messaging = new TextChat(account.id, vi.fn(), current.closed)
    messaging.initialize(threads)
    const online: Session = { ...current, messaging, contacts: [peer] }
    client.login.mockResolvedValueOnce(online)
    await enter()
    await user.click(button('联系人'))
    await user.click(button('联系人分组'))
    expect(screen.getByRole('heading', { name: '朋友甲' })).toBeVisible()
    expect(screen.getByText('女')).toBeVisible()
    expect(screen.getByText('名字')).toBeVisible()
    expect(screen.getByText('八号')).toBeVisible()
    expect(screen.getByText('demoeight')).toBeVisible()
    act(() => {
      const updated = { ...peer, publicName: '新名字', sex: 1 as const, handle: 'updated' }
      online.contacts = [updated]
      messaging.updatePeer(updated)
    })
    expect(screen.getByText('新名字')).toBeVisible()
    expect(screen.getByText('男')).toBeVisible()
    expect(screen.getByText('updated')).toBeVisible()
    expect(screen.queryByText('八号')).not.toBeInTheDocument()
    await user.click(button('发消息'))
    expect(screen.getByRole('heading', { name: '朋友甲' })).toBeVisible()
    expect(screen.queryByText('新名字')).not.toBeInTheDocument()
  })

  it('空备注时标题可与名字相同，切换到缺少公开资料的好友时不残留上一人的字段', async () => {
    const { client, session, enter, user } = setup()
    const contacts = [
      { id: 1, name: '八号', publicName: '八号', handle: 'demoeight', sex: 2 as const },
      { id: 5, name: '朋友乙' },
    ]
    client.login.mockResolvedValueOnce({ ...session(), contacts })
    await enter()
    await user.click(button('联系人'))
    await user.click(button('联系人分组'))
    expect(screen.getByRole('heading', { name: '八号' })).toBeVisible()
    expect(screen.getByText('八号', { selector: 'dd' })).toBeVisible()
    await user.click(button('朋友乙'))
    expect(screen.getByRole('heading', { name: '朋友乙' })).toBeVisible()
    expect(screen.getByText('未知')).toBeVisible()
    expect(screen.queryByText('名字')).not.toBeInTheDocument()
    expect(screen.queryByText('LightChat ID')).not.toBeInTheDocument()
    expect(screen.queryByText('女')).not.toBeInTheDocument()
  })
})

describe('个人信息', () => {
  async function openProfile(nextHandleDate?: string) {
    const { client, session, user, enter } = setup()
    const current = session()
    current.account = { ...account, handle: 'demoseven', sex: 1, nextHandleDate }
    const save = vi.fn<NonNullable<Session['updateProfile']>>()
    current.updateProfile = save
    client.login.mockResolvedValueOnce(current)
    await enter()
    await user.type(await screen.findByLabelText('消息草稿'), '留着')
    await user.click(button('账号设置'))
    await user.click(button('个人信息'))
    const page = screen.getByRole('region', { name: '个人信息' })
    return { page, user, current, save }
  }

  it('显示当前资料，取消编辑不发送，返回原私聊保留草稿', async () => {
    const { page, user, save } = await openProfile()
    expect(page).toHaveTextContent('demoseven')
    expect(button(/性别/)).toHaveTextContent('男')
    await user.click(button('头像'))
    expect(screen.getByRole('dialog', { name: '头像' })).toBeInTheDocument()
    await user.click(button('取消'))
    expect(save).not.toHaveBeenCalled()
    await user.click(button(/名字/))
    const name = screen.getByRole('textbox', { name: '名字' })
    expect(name).toHaveValue('测试用户')
    await user.clear(name)
    await user.type(name, '未保存')
    await user.click(button('取消'))
    await user.click(button(/名字/))
    expect(screen.getByRole('textbox', { name: '名字' })).toHaveValue('测试用户')
    await user.click(button('取消'))
    await user.click(button('会话'))
    expect(draft()).toHaveValue('留着')
    expect(save).not.toHaveBeenCalled()
  })

  it('逐项检查空白、Qt 长度及服务端字节数，保存只带去除空白后的名字', async () => {
    const { user, save, current } = await openProfile()
    save.mockImplementation(async change => { current.account = { ...current.account, ...change } })
    await user.click(button(/名字/))
    const name = screen.getByRole('textbox', { name: '名字' })
    for (const [value, text] of [['　 ', '名字不能为空'], ['a'.repeat(33), '32'], ['好'.repeat(22), '64']]) {
      fireEvent.change(name, { target: { value } })
      await user.click(button('确定'))
      expect(screen.getByRole('alert')).toHaveTextContent(text)
    }
    fireEvent.change(name, { target: { value: '  晨光 🌙　' } })
    await user.click(name)
    await user.keyboard('{Enter}')
    expect(save.mock.calls).toEqual([[{ name: '晨光 🌙' }]])
    expect(button(/名字/)).toHaveTextContent('晨光 🌙')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('预填 ID，取消或格式错误不提交，允许修改后重试并转小写', async () => {
    const { user, save, current } = await openProfile()
    const input = () => screen.getByRole('textbox', { name: 'LightChat ID' })
    await user.click(button(/^LightChat ID/))
    expect(input()).toHaveValue('demoseven')
    fireEvent.change(input(), { target: { value: '取消' } })
    await user.click(button('取消'))
    await user.click(button(/^LightChat ID/))
    expect(input()).toHaveValue('demoseven')
    for (const value of ['　', '1234567', '1234567890123', 'test_123', 'abc你好123']) {
      fireEvent.change(input(), { target: { value } })
      await user.click(button('确定'))
      expect(screen.getByRole('alert')).toHaveTextContent('8-12')
    }
    expect(save).not.toHaveBeenCalled()
    save.mockRejectedValueOnce(new Error()).mockImplementationOnce(async change => {
      current.account = { ...current.account, ...change }
    })
    fireEvent.change(input(), { target: { value: ' NewID007　' } })
    await user.click(button('确定'))
    expect(screen.getByRole('alert')).toHaveTextContent('资料保存失败')
    expect(input()).toHaveValue(' NewID007　')
    await user.click(button('确定'))
    expect(save.mock.calls).toEqual([[{ handle: 'newid007' }], [{ handle: 'newid007' }]])
    expect(button(/^LightChat ID/)).toHaveTextContent('newid007')
  })

  it('提交后才得知受限时显示原 ID 和服务端日期，不能重复提交', async () => {
    const { user, current, save } = await openProfile()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2024, 11, 30))
      save.mockImplementationOnce(async () => {
        current.account = { ...current.account, nextHandleDate: '2024-12-31' }
        throw new Error()
      })
      await user.click(button(/^LightChat ID/))
      const input = screen.getByRole('textbox', { name: 'LightChat ID' })
      fireEvent.change(input, { target: { value: 'newid007' } })
      await user.click(button('确定'))
      expect(input).toHaveValue('demoseven')
      expect(input).toHaveAttribute('readonly')
      expect(input).toHaveAccessibleDescription(/下次可修改日期：2024-12-31/)
      expect(button('确定')).toBeDisabled()
      expect(save).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('按本地日历显示下次日期，当天零点重新打开即可修改', async () => {
    const { user, save } = await openProfile('2024-12-31')
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(2024, 11, 30, 23, 59))
      await user.click(button(/^LightChat ID/))
      expect(screen.getByRole('textbox', { name: 'LightChat ID' })).toHaveAttribute('readonly')
      expect(screen.getByRole('dialog')).toHaveTextContent('下次可修改日期：2024-12-31')
      expect(button('确定')).toBeDisabled()
      await user.click(button('取消'))
      vi.setSystemTime(new Date(2024, 11, 31))
      await user.click(button(/^LightChat ID/))
      expect(screen.getByRole('textbox', { name: 'LightChat ID' })).not.toHaveAttribute('readonly')
      expect(screen.getByRole('dialog')).not.toHaveTextContent('下次可修改日期')
      expect(button('确定')).toBeEnabled()
      expect(save).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('性别可选未知，失败不改原值，等待重试时不能重复提交', async () => {
    const { user, save, current } = await openProfile()
    const pending = deferred<void>()
    save.mockRejectedValueOnce(new Error()).mockImplementationOnce(async change => {
      await pending.promise
      current.account = { ...current.account, ...change }
    })
    await user.click(button(/性别/))
    const sex = screen.getByRole('combobox', { name: '性别' })
    expect(sex).toHaveValue('1')
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['未知', '男', '女'])
    await user.selectOptions(sex, '0')
    await user.click(button('确定'))
    expect(await screen.findByRole('alert')).toHaveTextContent('资料保存失败')
    expect(current.account.sex).toBe(1)
    expect(sex).toHaveValue('0')
    await user.click(button('确定'))
    expect(button('取消')).toBeDisabled()
    expect(sex).toBeDisabled()
    expect(save.mock.calls).toEqual([[{ sex: 0 }], [{ sex: 0 }]])
    await act(async () => pending.resolve())
    expect(button(/性别/)).toHaveTextContent('未知')
  })
})

describe('删除联系人', () => {
  async function prepare() {
    const { user, session, enter, client } = setup()
    const current = session()
    const remove = vi.fn<NonNullable<Session['deleteFriend']>>()
    const messaging = new TextChat(account.id, vi.fn(), current.closed)
    messaging.initialize([{ ...threads[0], unread: 2 }, { ...threads[1], unread: 1 }])
    current.messaging = messaging
    current.deleteFriend = remove
    client.login.mockResolvedValueOnce(current)
    await enter()
    await user.type(await screen.findByLabelText('消息草稿'), '待删除')
    await user.click(button(/Lin/))
    await user.type(draft(), '保留')
    await user.click(button('联系人'))
    await user.click(button('联系人分组'))
    await user.click(button(/朋友甲/))
    await user.click(button('更多操作'))
    await user.click(button('删除联系人'))
    const dialog = screen.getByRole('dialog', { name: '删除联系人' })
    return { user, dialog, current, messaging, remove }
  }

  it('确认框默认取消，按 Enter 不会删除或丢失草稿', async () => {
    const { user, dialog, remove } = await prepare()
    expect(dialog).toHaveTextContent('将联系人“朋友甲”删除，同时隐藏与该联系人的私聊入口。')
    expect(button('取消')).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(remove).not.toHaveBeenCalled()
    await user.click(button('会话'))
    expect(button(/朋友甲/)).toHaveTextContent('待删除')
    expect(screen.getByLabelText('2 条未读')).toBeInTheDocument()
  })

  it('失败后保留资料可重试，等待期间不可重复提交，成功后只清理对应会话和草稿', async () => {
    const { user, dialog, current, messaging, remove } = await prepare()
    const request = deferred<void>()
    remove.mockRejectedValueOnce(new Error()).mockImplementationOnce(async id => {
      await request.promise
      current.contacts = current.contacts.filter(person => person.id !== id)
      messaging.initialize([threads[1]])
    })
    await user.click(button('确定'))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('删除联系人失败，请稍后重试')
    expect(button(/朋友甲/)).toBeInTheDocument()
    await user.click(button('确定'))
    expect(button('删除中…')).toBeDisabled()
    expect(button('取消')).toBeDisabled()
    expect(remove.mock.calls).toEqual([[1], [1]])
    await act(async () => request.resolve())
    expect(screen.getByText('已删除联系人')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '联系人资料' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /朋友甲/ })).not.toBeInTheDocument()
    await user.click(button('会话'))
    expect(draft()).toHaveValue('保留')
    act(() => messaging.addThread(threads[0]))
    await user.click(button(/朋友甲/))
    expect(draft()).toHaveValue('')
  })

  it('重连快照已不含删除的联系人时退出资料，复用原私聊也不恢复本方旧草稿', async () => {
    const { user, current, messaging, remove } = await prepare()
    remove.mockRejectedValueOnce(new Error())
    await user.click(button('确定'))
    act(() => {
      current.contacts = current.contacts.slice(1)
      messaging.initialize([threads[1]])
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '联系人资料' })).not.toBeInTheDocument()
    await user.click(button('会话'))
    expect(draft()).toHaveValue('保留')
    act(() => messaging.addThread(threads[0]))
    await user.click(button(/朋友甲/))
    expect(draft()).toHaveValue('')
  })

  it('关系失效时不能继续确认', async () => {
    const { dialog, current, messaging, remove } = await prepare()
    act(() => {
      const peer = { ...threads[0].peer, relation: 'inactive' as const }
      current.contacts = [peer]
      messaging.updatePeer(peer)
    })
    expect(within(dialog).getByRole('alert')).toHaveTextContent('好友关系已失效')
    expect(button('确定')).toBeDisabled()
    expect(remove).not.toHaveBeenCalled()
  })
})

describe('修改好友备注', () => {
  async function openEditor(remark = '同桌') {
    const { client, session, user, enter } = setup()
    const current = session()
    const updateRemark = vi.fn<NonNullable<Session['updateRemark']>>()
    const peer = { ...current.contacts[2], publicName: '朋友乙', remark, name: remark || '朋友乙' }
    const messaging = new TextChat(account.id, vi.fn(), current.closed)
    messaging.initialize([])
    const online: Session = { ...current, contacts: [peer], messaging, updateRemark }
    client.login.mockResolvedValueOnce(online)
    await enter()
    await user.click(button('联系人'))
    await user.click(button('联系人分组'))
    await user.click(button('更多操作'))
    await user.click(button('修改备注'))
    const dialog = screen.getByRole('dialog', { name: '修改备注' })
    const input = within(dialog).getByRole('textbox', { name: '备注' })
    function changeRelation(relation: Account['relation']) {
      act(() => {
        online.contacts = [{ ...peer, relation }]
        messaging.updatePeer(online.contacts[0])
      })
    }
    return { user, updateRemark, dialog, input, changeRelation }
  }

  it('预填本方备注，取消不发送，再次编辑丢弃旧输入', async () => {
    const { user, updateRemark, input } = await openEditor()
    expect(input).toHaveValue('同桌')
    await user.type(input, '临时')
    await user.click(button('取消'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(button('更多操作'))
    await user.click(button('修改备注'))
    expect(input).toHaveValue('同桌')
    expect(updateRemark).not.toHaveBeenCalled()
  })

  it('没有备注时不预填公开名字，空白及超长输入不能提交', async () => {
    const { user, updateRemark, input } = await openEditor('')
    expect(input).toHaveValue('')
    fireEvent.change(input, { target: { value: '　 ' } })
    await user.click(button('确定'))
    expect(screen.getByRole('alert')).toHaveTextContent('备注不能为空')
    fireEvent.change(input, { target: { value: '好'.repeat(85) + 'a' } })
    await user.click(button('确定'))
    expect(screen.getByRole('alert')).toHaveTextContent('255 字节')
    expect(updateRemark).not.toHaveBeenCalled()
  })

  it('保存中防止重复操作，失败保留输入，按回车重试成功后关闭', async () => {
    const { user, updateRemark, input } = await openEditor()
    const pending = deferred<void>()
    updateRemark.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error()).mockResolvedValueOnce()
    fireEvent.change(input, { target: { value: '  新备注　' } })
    await user.dblClick(button('确定'))
    expect(updateRemark).toHaveBeenCalledTimes(1)
    expect(updateRemark).toHaveBeenCalledWith(5, '新备注')
    expect(input).toBeDisabled()
    expect(button('取消')).toBeDisabled()
    await act(async () => pending.resolve())
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.click(button('更多操作'))
    await user.click(button('修改备注'))
    fireEvent.change(input, { target: { value: '重试备注' } })
    await user.click(button('确定'))
    expect(await screen.findByRole('alert')).toHaveTextContent('修改备注失败')
    expect(input).toHaveValue('重试备注')
    await user.click(input)
    await user.keyboard('{Enter}')
    expect(updateRemark).toHaveBeenLastCalledWith(5, '重试备注')
    expect(updateRemark).toHaveBeenCalledTimes(3)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('编辑期间关系查询失败或失效时提示原因，不能提交', async () => {
    const { user, dialog, changeRelation, updateRemark } = await openEditor()
    changeRelation('error')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('好友关系查询失败')
    expect(button('确定')).toBeDisabled()
    changeRelation('inactive')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('好友关系已失效')
    expect(button('确定')).toBeDisabled()
    await user.click(button('取消'))
    expect(screen.queryByRole('button', { name: '更多操作' })).not.toBeInTheDocument()
    expect(updateRemark).not.toHaveBeenCalled()
  })

  it('离线演示不提供修改入口', async () => {
    const { user } = setup()
    await user.click(button('体验离线演示'))
    await user.click(button('联系人'))
    await user.click(button('联系人分组'))
    expect(screen.queryByRole('button', { name: '更多操作' })).not.toBeInTheDocument()
  })
})

describe('联系人发起私聊', () => {
  function prepare() {
    const ui = setup()
    const session = ui.session()
    const write = vi.fn()
    const messaging = new TextChat(account.id, write, session.closed)
    messaging.initialize(threads)
    const refreshFriend = vi.fn().mockResolvedValue(true)
    const openChat = vi.fn<NonNullable<Session['openChat']>>()
    ui.client.login.mockResolvedValueOnce({ ...session, messaging, refreshFriend, openChat })
    return { ...ui, refreshFriend, openChat, messaging, write, peer: session.contacts[2] }
  }

  it('无会话时也能发起私聊，等待中禁用按钮，成功后只向新联系人发信', async () => {
    const { enter, user, messaging, openChat, refreshFriend, peer, write } = prepare()
    const opening = deferred<number>()
    openChat.mockReturnValue(opening.promise)
    await enter()
    await screen.findByRole('log')
    await user.click(button('联系人'))
    await user.click(button('联系人分组'))
    await user.click(button(/朋友乙/))
    expect(refreshFriend).toHaveBeenLastCalledWith(5)
    await user.dblClick(button('发消息'))
    expect(button('正在打开…')).toBeDisabled()
    expect(openChat).toHaveBeenCalledTimes(1)
    expect(openChat).toHaveBeenCalledWith(5)
    await act(async () => {
      messaging.addThread({ id: 32, peer, messages: [] })
      opening.resolve(32)
    })
    expect(screen.getByRole('heading', { name: '朋友乙' })).toBeVisible()
    await user.type(draft(), '好{Enter}')
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ thread_id: 32, touid: 5 }))
  })

  it('建聊失败可重试，切换联系人后迟到的建聊不会把页面切走', async () => {
    const { enter, user, messaging, openChat, peer } = prepare()
    const opening = deferred<number>()
    openChat.mockRejectedValueOnce(new Error()).mockReturnValueOnce(opening.promise)
    await enter()
    await user.click(button('联系人'))
    await user.click(button('联系人分组'))
    await user.click(button(/朋友乙/))
    await user.click(button('发消息'))
    expect(await screen.findByRole('alert')).toHaveTextContent('无法打开会话')
    await user.click(button('发消息'))
    await user.click(button(/Lin/))
    await act(async () => {
      messaging.addThread({ id: 32, peer, messages: [] })
      opening.resolve(32)
    })
    expect(screen.getByRole('heading', { name: 'Lin' })).toBeVisible()
    expect(screen.queryByRole('log')).not.toBeInTheDocument()
  })

  it('关系查询失败或失效时保留草稿并禁止按钮和回车发送，允许重新检查', async () => {
    const { enter, user, messaging, refreshFriend, write } = prepare()
    await enter()
    await screen.findByRole('log')
    await user.type(draft(), '草稿')
    for (const relation of ['checking', 'error', 'inactive'] as const) {
      act(() => messaging.updatePeer({ ...threads[0].peer, relation }))
      expect(button('发送消息')).toBeDisabled()
      await user.type(draft(), '{Enter}')
      expect(write).not.toHaveBeenCalled()
      expect(draft()).toHaveValue('草稿')
    }
    expect(screen.getByRole('alert')).toHaveTextContent('好友关系已失效')
    await user.click(button('重新检查'))
    expect(refreshFriend).toHaveBeenLastCalledWith(1)
    act(() => messaging.updatePeer({ ...threads[0].peer, relation: 'active' }))
    expect(button('发送消息')).toBeEnabled()
  })
})

describe('桌面导航与输入工具', () => {
  it('账号菜单支持 Esc 和点外部关闭，切换列表可从联系人返回私聊', async () => {
    const { user, enter } = setup()
    await enter()
    await screen.findByRole('log')
    const settings = button('账号设置')
    expect(button('会话')).toHaveAttribute('aria-pressed', 'true')
    await user.click(settings)
    expect(button('退出登录')).toBeEnabled()
    await user.keyboard('{Escape}')
    expect(settings).toHaveFocus()
    expect(settings).toHaveAttribute('aria-expanded', 'false')
    await user.click(settings)
    await user.click(button('联系人'))
    await user.click(button('联系人分组'))
    expect(screen.queryByRole('button', { name: '退出登录' })).not.toBeInTheDocument()
    expect(button('联系人')).toHaveAttribute('aria-pressed', 'true')
    await user.click(button(/朋友乙/))
    expect(screen.getByText('other')).toBeVisible()
    await user.click(button(/Lin/))
    await user.click(button('查看会话'))
    expect(screen.getByRole('log')).toHaveTextContent('早上好')
  })

  it('表情替换选区后光标回到草稿，直到确认发送才提交', async () => {
    const { user, enter, enableChat } = setup()
    const { write } = enableChat()
    await enter()
    await screen.findByRole('log')
    await user.type(draft(), '你好呀')
    const input = draft() as HTMLTextAreaElement
    input.setSelectionRange(1, 2)
    await user.click(button('表情'))
    await user.click(button('🙂'))
    expect(input).toHaveValue('你🙂呀')
    expect(input.selectionStart).toBe(3)
    expect(input).toHaveFocus()
    expect(write).not.toHaveBeenCalled()
    expect(button('表情')).toHaveAttribute('aria-expanded', 'false')
    await user.keyboard('{Enter}')
    expect(write.mock.calls[0][0].text_array[0].content).toBe('你🙂呀')
  })

  it('清空仅有表情的草稿后，重新打开会话不会恢复已删内容', async () => {
    const { user, enter } = setup()
    await enter()
    await screen.findByRole('log')
    await user.click(button('表情'))
    await user.click(button('🙂'))
    fireEvent.change(draft(), { target: { value: '' } })
    await user.click(button(/Lin/))
    await user.click(button(/朋友甲/))
    expect(draft()).toHaveValue('')
  })

  it('切换会话时关闭表情面板，保留各自的草稿', async () => {
    const { user, enter } = setup()
    await enter()
    await screen.findByRole('log')
    await user.click(button('表情'))
    await user.click(button('🙂'))
    await user.click(button('表情'))
    await user.click(button(/Lin/))
    expect(screen.queryByRole('button', { name: '🙂' })).not.toBeInTheDocument()
    expect(draft()).toHaveValue('')
    await user.click(button(/朋友甲/))
    expect(draft()).toHaveValue('🙂')
  })
})

describe('会话', () => {
  it('仅接收方有下载入口，取消另存为不取块，切换私聊后保留任务，保存后可再次下载', async () => {
    const { enter, user, session, client, conversations } = setup()
    const file = { id: '11111111-2222-4333-8444-555555555555', name: '记录:1?.bin', size: 3 }
    const message = { id: 41, file, mine: false, time: '10:00', text: '' }
    const pending = deferred<void>()
    const writer = { write: vi.fn(), close: vi.fn() }
    const picker = vi.fn().mockRejectedValueOnce(new DOMException('', 'AbortError'))
      .mockResolvedValue({ createWritable: async () => writer })
    vi.stubGlobal('showSaveFilePicker', picker)
    try {
      const read = vi.fn(async () => {
        await pending.promise
        return { error: 0, file_id: file.id, offset: 0, file_size: 3, complete: true, data: 'AP9B' }
      })
      conversations.mockResolvedValue([{ ...threads[0], messages: [message, { ...message, mine: true, id: 42 }] }, threads[1]])
      client.login.mockResolvedValueOnce({ ...session(), downloads: new Downloads(read) })
      await enter()
      await user.click(await screen.findByRole('button', { name: '下载' }))
      expect(picker).toHaveBeenCalledWith({ suggestedName: '记录_1_.bin' })
      expect(read).not.toHaveBeenCalled()
      await user.click(button('下载'))
      await user.click(button('暂停下载'))
      expect(button('继续下载')).toBeEnabled()
      await user.click(button(/Lin/))
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
      await user.click(button(/朋友甲/))
      expect(screen.getByRole('progressbar', { name: '下载进度' })).toHaveValue(0)
      await user.click(button('继续下载'))
      expect(picker).toHaveBeenCalledTimes(2)
      await act(async () => pending.resolve())
      expect(writer.close).toHaveBeenCalledOnce()
      expect(screen.getByText('已下载')).toBeVisible()
      await user.click(button('再次下载'))
      expect(read).toHaveBeenCalledTimes(3)
      expect(writer.write).toHaveBeenCalledTimes(2)
      expect(writer.close).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('自动上传中切换私聊，完成后只向原私聊发送文件且不覆盖新草稿', async () => {
    const { enter, user, session, client } = setup()
    const current = session()
    const write = vi.fn()
    const pending = deferred<void>()
    const uploadFile = vi.fn().mockReturnValue(pending.promise)
    const chat = new TextChat(account.id, write, current.closed)
    chat.initialize(threads)
    client.login.mockResolvedValueOnce({ ...current, messaging: chat, uploadFile })
    await enter()
    await screen.findByRole('log')
    await user.upload(screen.getByLabelText('选择附件'), new File(['1'], '甲.txt'))
    await user.click(button('发送消息'))
    expect(button('发送消息')).toBeDisabled()
    expect(write).not.toHaveBeenCalled()
    await user.click(button(/Lin/))
    await user.type(draft(), '新草稿')
    await act(async () => pending.resolve())
    expect(draft()).toHaveValue('新草稿')
    expect(write).toHaveBeenCalledOnce()
    expect(write.mock.calls[0][0]).toMatchObject({ thread_id: 30, touid: 1 })
    expect(button(/朋友甲/)).toHaveTextContent('［文件］甲.txt')
    await user.click(button(/朋友甲/))
    expect(draft()).toHaveValue('')
    expect(screen.getByRole('group', { name: '文件 甲.txt' })).toHaveTextContent('1 B')
    act(() => current.close())
  })

  it('发送期间暂停上传，切换私聊后继续，忽略旧进度和旧结果，只向原会话提交一次', async () => {
    const { enter, user, session, client } = setup()
    const current = session()
    const write = vi.fn()
    const first = deferred<void>()
    const second = deferred<void>()
    const uploadFile = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const chat = new TextChat(account.id, write, current.closed)
    chat.initialize(threads)
    client.login.mockResolvedValueOnce({ ...current, messaging: chat, uploadFile })
    await enter()
    await screen.findByRole('log')
    await user.upload(screen.getByLabelText('选择附件'), new File(['12'], '甲.txt'))
    await user.click(button('发送消息'))
    await user.click(button('暂停上传 甲.txt'))
    await user.click(button(/Lin/))
    await user.type(draft(), '保留')
    await user.click(button(/朋友甲/))
    expect(button('发送消息')).toBeDisabled()
    expect(screen.getByText('上传已暂停，继续后发送')).toBeVisible()
    await user.click(button('继续上传 甲.txt'))
    expect(uploadFile).toHaveBeenCalledTimes(2)
    await act(async () => {
      uploadFile.mock.calls[0][3](2)
      first.resolve()
    })
    expect(screen.getByRole('progressbar')).toHaveValue(0)
    expect(write).not.toHaveBeenCalled()
    await user.click(button(/Lin/))
    await act(async () => second.resolve())
    expect(write).toHaveBeenCalledOnce()
    expect(write.mock.calls[0][0]).toMatchObject({ thread_id: 30, touid: 1 })
    expect(draft()).toHaveValue('保留')
    act(() => current.close())
  })

  it('自动上传过程中移除附件不发出原草稿，迟到的完成通知不能清空后续编辑', async () => {
    const { enter, user, session, client } = setup()
    const current = session()
    const write = vi.fn()
    const pending = deferred<void>()
    const uploadFile = vi.fn().mockReturnValue(pending.promise)
    const chat = new TextChat(account.id, write, current.closed)
    chat.initialize(threads)
    client.login.mockResolvedValueOnce({ ...current, messaging: chat, uploadFile })
    await enter()
    await screen.findByRole('log')
    await user.type(draft(), '先看')
    await user.upload(screen.getByLabelText('选择附件'), new File(['1'], '甲.txt'))
    await user.click(button('上传 甲.txt'))
    await user.click(button('发送消息'))
    expect(uploadFile).toHaveBeenCalledOnce()
    await user.click(button('移除附件 甲.txt'))
    expect(uploadFile.mock.calls[0][2].aborted).toBe(true)
    await user.type(draft(), '再看')
    await act(async () => pending.resolve())
    expect(write).not.toHaveBeenCalled()
    expect(draft()).toHaveValue('先看再看')
    expect(button('发送消息')).toBeEnabled()
    act(() => current.close())
  })

  it('上传时切换会话保留进度，移除附件、删除会话和退出会取消请求', async () => {
    const { enter, user, session, client } = setup()
    const current = session()
    const chat = new TextChat(account.id, vi.fn(), current.closed)
    chat.initialize(threads)
    const uploadFile = vi.fn<NonNullable<Session['uploadFile']>>().mockImplementation(
      async (_, file, signal, progress) => {
        progress(file.size / 2)
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error())))
      })
    client.login.mockResolvedValueOnce({ ...current, messaging: chat, uploadFile })
    await enter()
    await screen.findByRole('log')
    const start = async () => {
      await user.upload(screen.getByLabelText('选择附件'), new File(['12'], '甲.txt'))
      await user.click(button('上传 甲.txt'))
      expect(screen.getByText('50%')).toBeVisible()
      return uploadFile.mock.calls.at(-1)![2]
    }
    const first = await start()
    await user.click(button(/Lin/))
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument()
    await user.click(button(/朋友甲/))
    expect(screen.getByRole('progressbar')).toHaveValue(1)
    expect(first.aborted).toBe(false)
    await user.click(button('移除附件 甲.txt'))
    expect(first.aborted).toBe(true)
    const second = await start()
    act(() => chat.initialize([threads[1]]))
    expect(second.aborted).toBe(true)
    const third = await start()
    await user.click(button('账号设置'))
    await user.click(button('退出登录'))
    expect(third.aborted).toBe(true)
    expect(new Set(uploadFile.mock.calls.map(([id]) => id)).size).toBe(3)
  })

  it('分会话保留附件，快照移除私聊或退出时清理对应文件', async () => {
    const { user, enter, enableChat } = setup()
    const { chat } = enableChat()
    await enter()
    await screen.findByRole('log')
    await user.upload(screen.getByLabelText('选择附件'), new File(['1'], '甲.txt'))
    expect(button(/朋友甲/)).toHaveTextContent('［草稿］附件 甲.txt')
    await user.click(button(/Lin/))
    expect(screen.queryByRole('list', { name: '附件预览' })).not.toBeInTheDocument()
    await user.upload(screen.getByLabelText('选择附件'), new File(['2'], '乙.txt'))
    await user.type(draft(), '保留')
    await user.click(button(/朋友甲/))
    expect(button('移除附件 甲.txt')).toBeVisible()
    expect(draft()).toHaveValue('')
    act(() => chat.initialize([threads[1]]))
    expect(button('移除附件 乙.txt')).toBeVisible()
    expect(draft()).toHaveValue('保留')
    act(() => chat.addThread(threads[0]))
    await user.click(button(/朋友甲/))
    expect(screen.queryByRole('list', { name: '附件预览' })).not.toBeInTheDocument()
    await user.click(button('账号设置'))
    await user.click(button('退出登录'))
    await enter()
    await user.click(await screen.findByRole('button', { name: /Lin/ }))
    expect(draft()).toHaveValue('')
    expect(screen.queryByRole('list', { name: '附件预览' })).not.toBeInTheDocument()
  })

  it('区分加载状态与空列表，空列表不显示输入区', async () => {
    const { conversations, enter } = setup()
    const list = deferred<Conversation[]>()
    conversations.mockReturnValue(list.promise)
    await enter()
    expect(await screen.findByRole('status')).toHaveTextContent('正在加载会话')
    expect(screen.queryByText('暂无会话')).not.toBeInTheDocument()
    await act(async () => list.resolve([]))
    expect(screen.getByRole('status')).toHaveTextContent('暂无会话')
    expect(screen.queryByLabelText('消息草稿')).not.toBeInTheDocument()
  })

  it('加载失败时允许重试，不需要重新登录', async () => {
    const { client, user, enter, conversations } = setup()
    conversations.mockRejectedValueOnce(new Error('内部诊断'))
    await enter()
    expect(await screen.findByRole('alert')).toHaveTextContent('会话加载失败')
    expect(screen.queryByText('暂无会话')).not.toBeInTheDocument()
    await user.click(button('重新加载'))
    await screen.findByRole('log')
    expect(client.login).toHaveBeenCalledTimes(1)
    expect(conversations).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(button(/朋友甲/)).toHaveAttribute('aria-current', 'true')
  })

  it('根据联系人搜索和清空搜索，区分无匹配项与空列表', async () => {
    const { user, enter } = setup()
    await enter()
    await screen.findByRole('log')
    const search = screen.getByLabelText('搜索会话')
    await user.type(search, 'li')
    expect(screen.queryByRole('button', { name: /朋友甲/ })).not.toBeInTheDocument()
    expect(button(/Lin/)).toHaveAttribute('aria-current', 'true')
    await user.type(search, 'x')
    expect(screen.getByRole('status')).toHaveTextContent('没有匹配的会话')
    expect(screen.queryByRole('log')).not.toBeInTheDocument()
    await user.click(button('清空搜索'))
    expect(button(/朋友甲/)).toBeVisible()
  })

  it('切换会话时更新记录并隔离草稿，退出清除草稿', async () => {
    const { user, enter } = setup()
    await enter()
    expect(await screen.findByRole('log')).toHaveTextContent('暂无消息记录')
    await user.type(draft(), '待编辑')
    await user.click(button(/Lin/))
    expect(draft()).toHaveValue('')
    expect(within(screen.getByRole('log')).getByText('早上好')).toBeVisible()
    await user.click(button(/朋友甲/))
    expect(draft()).toHaveValue('待编辑')
    await user.click(button('账号设置'))
    await user.click(button('退出登录'))
    expect(await screen.findByLabelText('邮箱')).toHaveValue('')
    expect(password()).toHaveValue('')
    await enter()
    expect(await screen.findByLabelText('消息草稿')).toHaveValue('')
  })

  it('退出后取消旧请求，迟到的响应不会替换新列表', async () => {
    const { client, user, enter, conversations } = setup()
    const old = deferred<Conversation[]>()
    conversations.mockReturnValueOnce(old.promise)
    await enter()
    await screen.findByRole('status')
    const session = await client.login.mock.results[0].value
    await user.click(button('账号设置'))
    await user.click(button('退出登录'))
    expect(session.closed.aborted).toBe(true)
    await enter()
    await screen.findByRole('log')
    await act(async () => old.resolve([]))
    expect(button(/朋友甲/)).toBeVisible()
  })

  it('联系人独立于会话，可从资料页返回已有会话', async () => {
    const { enter, user } = setup()
    await enter()
    await screen.findByRole('log')
    await user.click(button('联系人'))
    await user.click(button('联系人分组'))
    await user.click(button(/朋友乙/))
    expect(screen.getByText('尚未建立会话')).toBeVisible()
    expect(screen.queryByRole('button', { name: '查看会话' })).not.toBeInTheDocument()
    await user.click(button(/Lin/))
    await user.click(button('查看会话'))
    expect(screen.getByRole('log')).toHaveTextContent('早上好')
  })

  it.each(['登录中', '订阅前', '聊天中'])('%s收到异地登录提示，重新输入时清除，主动退出后不再显示', async phase => {
    const { client, session, user, enter } = setup()
    const controller = new AbortController()
    if (phase === '登录中') client.login.mockRejectedValueOnce(new SessionReplaced())
    else client.login.mockResolvedValueOnce({ ...session(), closed: controller.signal })
    if (phase === '订阅前') controller.abort(new SessionReplaced())
    await enter()
    if (phase === '聊天中') {
      await screen.findByRole('log')
      await user.type(draft(), '待编辑')
      act(() => controller.abort(new SessionReplaced()))
    }
    expect(await screen.findByRole('alert')).toHaveTextContent('账号已在别处登录，请重新登录。')
    expect(screen.queryByRole('log')).not.toBeInTheDocument()
    expect(password()).toHaveValue('')
    await user.type(email(), 'x')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await enter()
    expect(await screen.findByLabelText('消息草稿')).toHaveValue('')
    await user.click(button('账号设置'))
    await user.click(button('退出登录'))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('离开页面时关闭会话，返回登录页不显示断线错误', async () => {
    const { client, enter } = setup()
    await enter()
    await screen.findByRole('log')
    const current = await client.login.mock.results[0].value
    fireEvent(window, new Event('pagehide'))
    expect(current.closed.aborted).toBe(true)
    expect(email()).toHaveValue('')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('断线后清空草稿和搜索，再次登录失败不显示旧用户', async () => {
    const { client, user, enter } = setup()
    await enter()
    await screen.findByRole('log')
    await user.type(screen.getByLabelText('搜索会话'), 'Lin')
    await user.type(draft(), '旧草稿')
    const old = await client.login.mock.results[0].value
    act(() => old.close())
    expect(await screen.findByRole('alert')).toHaveTextContent('连接已断开，请重新登录。')
    client.login.mockRejectedValueOnce(new Error())
    await enter()
    expect(await screen.findByRole('alert')).toHaveTextContent('登录失败')
    expect(screen.queryByText(account.name)).not.toBeInTheDocument()
    expect(screen.queryByRole('log')).not.toBeInTheDocument()
    expect(password()).toHaveValue('')
    await enter()
    await screen.findByRole('log')
    expect(screen.getByLabelText('搜索会话')).toHaveValue('')
    await user.click(button(/Lin/))
    expect(draft()).toHaveValue('')
  })
})
