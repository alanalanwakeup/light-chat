import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Inbox, LogOut, MessageCircle, Search, SendHorizontal, Users, X } from 'lucide-react'
import { Avatar } from './Avatar'
import { Login } from './Login'
import type { Account, ChatClient, Conversation, Session } from './client'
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

function InboxView({ session, onLogout }: { session: Session, onLogout: () => void }) {
  const { account, contacts } = session
  const [list, setList] = useState<ListState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [directory, setDirectory] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<number>()
  const [drafts, setDrafts] = useState<Record<number, string>>({})

  useEffect(() => {
    let current = true
    setList({ status: 'loading' })
    session.conversations().then(
      items => { if (current) setList({ status: 'ready', items }) },
      () => { if (current) setList({ status: 'error' }) },
    )
    return () => { current = false }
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
          {!directory && list.status === 'error' && (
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
          )) : filtered.map(({ id, peer, messages, hasHistory }) => {
            const last = messages.at(-1)
            return (
              <button key={id} className="thread" aria-current={id === active.id}
                onClick={() => setSelected(id)}>
                <Avatar person={peer} />
                <span className="summary">
                  <strong>{peer.name}</strong>
                  <span>{drafts[id] ? '［草稿］' + drafts[id] : last?.text ?? (hasHistory ? '已有消息' : '暂无消息')}</span>
                </span>
                <time>{last?.time}</time>
              </button>
            )
          })}
        </div>
        <footer>
          <Avatar person={account} />
          <strong>{account.name}</strong>
          <span className="badge">{session.demo ? '离线演示' : '已连接'}</span>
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
  back: () => void
  draft: string
  edit: (value: string) => void
}

function Chat({ account, thread, back, draft, edit }: ChatProps) {
  const { peer, messages } = thread
  const history = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = history.current
    if (element) element.scrollTop = element.scrollHeight
  }, [])

  return (
    <section className="chat" aria-label={`与${peer.name}的对话`}>
      <header>
        <button className="icon back" aria-label="返回会话列表" onClick={back}><ArrowLeft /></button>
        <Avatar person={peer} />
        <h2>{peer.name}</h2>
      </header>
      <div className="history" ref={history} role="log" aria-label="消息记录">
        {!messages.length && (
          <div className="profile">
            <Avatar person={peer} />
            <h3>{peer.name}</h3>
            <span>{thread.hasHistory ? '历史消息尚未加载' : '暂无消息记录'}</span>
          </div>
        )}
        {messages.map(({ id, mine, text, time }) => (
          <div className={mine ? 'message mine' : 'message'} key={id}>
            <Avatar person={mine ? account : peer} />
            <div>
              <span className="sr-only">{mine ? '我' : peer.name}</span>
              <p>{text}</p>
              <time>{time}</time>
            </div>
          </div>
        ))}
      </div>
      <div className="composer">
        <textarea aria-label="消息草稿" placeholder="输入消息…" rows={2} value={draft}
          onChange={e => edit(e.target.value)} />
        <div>
          <span>当前仅可编辑草稿</span>
          <button disabled aria-label="发送消息"><SendHorizontal /></button>
        </div>
      </div>
    </section>
  )
}
