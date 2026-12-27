import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowLeft, Inbox, LogOut, MessageCircle, Search, SendHorizontal, Users, X } from 'lucide-react'
import { Avatar } from './Avatar'
import { Login } from './Login'
import type { Account, ChatClient, Conversation, Message, Messaging, Session } from './client'
import { textProblem } from './messages'
import mark from './mark.svg'

export function App({ client }: { client: ChatClient }) {
  const [session, setSession] = useState<Session>()
  const [notice, setNotice] = useState<string>()

  useEffect(() => {
    if (!session) return
    function disconnected() {
      setNotice('连接已断开，请重新登录。')
      setSession(undefined)
    }
    const close = () => session.close()
    if (session.closed.aborted) disconnected()
    else session.closed.addEventListener('abort', disconnected)
    window.addEventListener('pagehide', close)
    return () => {
      session.closed.removeEventListener('abort', disconnected)
      window.removeEventListener('pagehide', close)
      close()
    }
  }, [session])

  return session
    ? <InboxView session={session} onLogout={() => { setNotice(undefined); setSession(undefined) }} />
    : <Login client={client} notice={notice} onLogin={setSession} />
}

type ListState =
  | { status: 'loading' | 'error' }
  | { status: 'ready', items: readonly Conversation[] }

function threadPreview(draft: string | undefined, last?: Message, hasHistory?: boolean) {
  if (draft) return '［草稿］' + draft
  if (!last) return hasHistory ? '已有消息' : '暂无消息'
  if ('state' in last && last.state !== 'sending') return '［待重试］' + last.text
  return last.text
}

const localConnection = { online: () => true, subscribe: () => () => {} }

function InboxView({ session, onLogout }: { session: Session, onLogout: () => void }) {
  const { account, contacts, connection = localConnection } = session
  const online = useSyncExternalStore(connection.subscribe, connection.online)
  const [list, setList] = useState<ListState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [directory, setDirectory] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<number>()
  const [drafts, setDrafts] = useState<Record<number, string>>({})

  useEffect(() => {
    let current = true
    const update = (items: readonly Conversation[]) => setList({ status: 'ready', items })
    setList({ status: 'loading' })
    // 首次加载途中断网时，订阅仍能接到重连后的列表。
    const unsubscribe = session.messaging?.subscribe(update)
    session.conversations().then(
      items => { if (current && !session.messaging) update(items) },
      () => { if (current) setList({ status: 'error' }) },
    )
    return () => { current = false; unsubscribe?.() }
  }, [session, attempt])

  const items = list.status === 'ready' ? list.items : []
  const matches = (peer: Account) => peer.name.toLowerCase().includes(query.trim().toLowerCase())
  const people = contacts.filter(matches)
  const filtered = items.filter(item => matches(item.peer))
  const active = filtered.find(item => item.id === selected) ?? filtered[0]
  const person = people.find(contact => contact.id === selected) ?? people[0]
  const related = items.find(item => item.peer.id === person?.id)
  const label = directory ? '联系人' : '会话'

  function search(value: string) {
    setQuery(value)
    setSelected(undefined)
  }
  function switchList(showContacts: boolean, id?: number) {
    setDirectory(showContacts)
    setQuery('')
    setSelected(id)
  }
  const back = () => setSelected(undefined)

  return (
    <main className={selected === undefined ? 'inbox' : 'inbox opened'}>
      <aside aria-label={label + '列表'}>
        <h1 className="brand"><img src={mark} alt="" />LightChat</h1>
        <div className="field search">
          <Search />
          <input aria-label={'搜索' + label} placeholder={'搜索' + label} value={query}
            onChange={e => search(e.target.value)} />
          {query && <button className="icon" aria-label="清空搜索" onClick={() => search('')}><X /></button>}
        </div>
        <nav aria-label="切换列表">
          <button aria-pressed={!directory} onClick={() => switchList(false)}><MessageCircle />会话</button>
          <button aria-pressed={directory} onClick={() => switchList(true)}><Users />联系人</button>
        </nav>
        <div className="threads">
          {!directory && list.status === 'loading' && <p role="status">正在加载会话…</p>}
          {!directory && online && list.status === 'error' && (
            <div className="notice" role="alert">
              会话加载失败
              <button onClick={() => setAttempt(attempt + 1)}>重新加载</button>
            </div>
          )}
          {(directory ? !people.length : list.status === 'ready' && !filtered.length) && (
            <div className="notice" role="status">
              <Inbox />{(directory ? contacts : items).length ? '没有匹配的' + label : '暂无' + label}
            </div>
          )}
          {directory ? people.map(peer => (
            <button key={peer.id} className="thread" aria-current={person.id === peer.id}
              onClick={() => setSelected(peer.id)}>
              <Avatar person={peer} />
              <span className="summary">
                <strong>{peer.name}</strong>
                {peer.handle && <span>@{peer.handle}</span>}
              </span>
            </button>
          )) : filtered.map(({ id, peer, messages, hasHistory, unread }) => {
            const last = messages.at(-1)
            return (
              <button key={id} className="thread" aria-current={id === active.id}
                onClick={() => setSelected(id)}>
                <Avatar person={peer} />
                <span className="summary">
                  <strong>{peer.name}</strong>
                  <span>{threadPreview(drafts[id], last, hasHistory)}</span>
                </span>
                <span className="activity">
                  {last?.time && <time>{last.time}</time>}
                  {!!unread && <span className="unread" aria-label={unread + ' 条未读'}>
                    {unread > 99 ? '99+' : unread}
                  </span>}
                </span>
              </button>
            )
          })}
        </div>
        <footer>
          <Avatar person={account} />
          <strong>{account.name}</strong>
          <span className={online ? 'badge' : 'badge waiting'} aria-live="polite">
            {session.demo ? '离线演示' : online ? '已连接' : '正在重连…'}
          </span>
          <button className="icon" aria-label="退出登录" title="退出登录" onClick={onLogout}><LogOut /></button>
        </footer>
      </aside>
      {directory && person ? (
        <section className="chat">
          <header>
            <button className="icon back" aria-label="返回联系人列表" onClick={back}><ArrowLeft /></button>
            <h2>联系人资料</h2>
          </header>
          <div className="profile">
            <Avatar person={person} />
            <h3>{person.name}</h3>
            {person.handle && <span>@{person.handle}</span>}
            {related ? (
              <button className="primary" onClick={() => switchList(false, related.id)}>
                <MessageCircle />查看会话
              </button>
            ) : list.status === 'ready' && <span>尚未建立会话</span>}
          </div>
        </section>
      ) : !directory && active ? (
        <Chat key={selected ?? 'first-' + active.id} account={account} thread={active} back={back}
          messaging={session.messaging} online={online} opened={selected !== undefined}
          draft={drafts[active.id] ?? ''} edit={text => setDrafts({ ...drafts, [active.id]: text })} />
      ) : (
        <section className="placeholder"><MessageCircle />请选择{label}</section>
      )}
    </main>
  )
}

interface ChatProps {
  account: Account
  thread: Conversation
  messaging?: Messaging
  online: boolean
  opened: boolean
  back: () => void
  draft: string
  edit: (value: string) => void
}

function Delivery({ message, threadId, messaging, online }: {
  message: Message, threadId: number, messaging?: Messaging, online: boolean
}) {
  if (!('state' in message)) {
    return <><time>{message.time}</time>{message.mine && messaging && <span>已发送</span>}</>
  }
  if (message.state === 'sending') return '发送中…'
  return (
    <>
      <span>{message.state === 'timeout' ? '确认超时' : '发送失败'}</span>
      <button disabled={!online} onClick={() => messaging?.retry(threadId, message.id)}>重试</button>
    </>
  )
}

const narrow = () => window.matchMedia?.('(max-width: 700px)')
function watchVisibility(update: () => void) {
  const media = narrow()
  media?.addEventListener('change', update)
  document.addEventListener('visibilitychange', update)
  return () => {
    media?.removeEventListener('change', update)
    document.removeEventListener('visibilitychange', update)
  }
}

function Chat({ account, thread, messaging, online, opened, back, draft, edit }: ChatProps) {
  const { peer, messages } = thread
  const history = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const problem = messaging && textProblem(draft)
  const canSend = online && !!messaging && !!draft.trim() && !problem
  const visible = useSyncExternalStore(watchVisibility,
    () => !document.hidden && (opened || !narrow()?.matches))

  useEffect(() => {
    if (!visible || !messaging) return
    messaging.view(thread.id)
    return () => messaging.view()
  }, [visible, messaging, thread.id])

  useEffect(() => {
    if (visible && thread.sync === 'ready' && thread.unread && thread.latestId) {
      messaging?.markRead(thread.id, thread.latestId)
    }
  }, [visible, messaging, thread.id, thread.sync, thread.unread, thread.latestId, messages])

  function send() {
    if (!canSend || !messaging.send(thread.id, draft)) return
    edit('')
    input.current?.focus()
  }

  useLayoutEffect(() => {
    const element = history.current
    if (element) element.scrollTop = element.scrollHeight
  }, [messages.length, visible])

  return (
    <section className="chat" aria-label={`与${peer.name}的对话`}>
      <header>
        <button className="icon back" aria-label="返回会话列表" onClick={back}><ArrowLeft /></button>
        <Avatar person={peer} />
        <h2>{peer.name}</h2>
      </header>
      {thread.sync === 'loading' && !messages.length && <div className="sync" role="status">正在同步消息…</div>}
      {(thread.sync === 'error' || thread.sync === 'readError') && (
        <div className="sync" role="alert">
          {thread.sync === 'error' ? '历史消息加载失败' : '已读状态更新失败'}
          <button onClick={() => messaging?.view(thread.id)}>重新同步</button>
        </div>
      )}
      <div className="history" ref={history} role="log" aria-label="消息记录">
        {!messages.length && thread.sync !== 'loading' && thread.sync !== 'error' && (
          <div className="profile">
            <Avatar person={peer} />
            <h3>{peer.name}</h3>
            <span>{thread.hasHistory ? '历史消息尚未加载' : '暂无消息记录'}</span>
          </div>
        )}
        {messages.map(message => (
          <div className={message.mine ? 'message mine' : 'message'} key={message.id}>
            <Avatar person={message.mine ? account : peer} />
            <div>
              <span className="sr-only">{message.mine ? '我' : peer.name}</span>
              <p>{message.text}</p>
              <div className="delivery">
                <Delivery online={online} message={message} threadId={thread.id} messaging={messaging} />
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="composer">
        <textarea ref={input} aria-label="消息草稿" placeholder="输入消息…" rows={2} value={draft}
          onChange={e => edit(e.target.value)}
          onKeyDown={e => {
            if (!messaging || e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing ||
                e.nativeEvent.keyCode === 229) return
            e.preventDefault()
            if (!e.repeat) send()
          }} />
        <div>
          {!online ? <span role="status">正在重连，草稿已保留</span>
            : problem ? <span role="alert">{problem}</span>
            : <span>{messaging ? 'Enter 发送，Shift + Enter 换行' : '当前仅可编辑草稿'}</span>}
          <button disabled={!canSend} onClick={send} aria-label="发送消息"><SendHorizontal /></button>
        </div>
      </div>
    </section>
  )
}
