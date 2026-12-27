import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { App } from './App'
import type { Account, ChatClient, Conversation, Session } from './client'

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
  const client = { login: vi.fn<ChatClient['login']>().mockImplementation(async () => session()) }
  render(<App client={client} />)
  const user = userEvent.setup()
  async function enter() {
    await user.clear(email())
    await user.type(email(), 'a@b.cn')
    await user.type(password(), 'x')
    await user.click(button('登录'))
  }
  return { user, client, enter, conversations, session }
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const email = () => screen.getByLabelText('邮箱')
const password = () => screen.getByLabelText('密码')
const draft = () => screen.getByLabelText('消息草稿')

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

  it('登录期间禁用两个入口，等待登录成功后再加载会话', async () => {
    const { enter, client, session, conversations, user } = setup()
    const login = deferred<Session>()
    client.login.mockReturnValue(login.promise)
    await enter()
    expect(await screen.findByRole('button', { name: '登录中…' })).toBeDisabled()
    expect(button('体验离线演示')).toBeDisabled()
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
    expect(button('发送消息')).toBeDisabled()
    expect(client.login).not.toHaveBeenCalled()
  })
})

describe('会话', () => {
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
    await user.click(button(/朋友乙/))
    expect(screen.getByText('尚未建立会话')).toBeVisible()
    expect(screen.queryByRole('button', { name: '查看会话' })).not.toBeInTheDocument()
    await user.click(button(/Lin/))
    await user.click(button('查看会话'))
    expect(screen.getByRole('log')).toHaveTextContent('早上好')
  })

  it('断线后清空草稿和搜索，再次登录失败不显示旧用户', async () => {
    const { client, user, enter } = setup()
    await enter()
    await screen.findByRole('log')
    await user.type(screen.getByLabelText('搜索会话'), 'Lin')
    await user.type(draft(), '旧草稿')
    const old = await client.login.mock.results[0].value
    act(() => old.close())
    expect(await screen.findByRole('alert')).toHaveTextContent('连接已断开')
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
