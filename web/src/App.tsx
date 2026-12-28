import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowLeft, Inbox, MessageCircle, X } from 'lucide-react'
import { Avatar, Avatars } from './Avatar'
import { Login, loginNotice } from './Login'
import type { Account, ChatClient, Conversation, Message, Messaging, Session } from './client'
import { canMessage } from './messages'
import { useHistoryWindow } from './useHistoryWindow'
import { Sidebar } from './Tools'
import { Composer } from './Composer'
import type { DownloadTask } from './downloads'
import type { UploadTask } from './uploads'
import { emptyDraft, fileSize, type Draft } from './attachments'
import { applicantProfile, ApplicationDetails, GroupLabel, NewFriends, useApplications } from './NewFriends'
import { FriendRequest } from './FriendRequest'
import { UserSearch } from './UserSearch'
import { ProfilePage } from './ProfilePage'
import { ContactMenu } from './ContactMenu'

export function App({ client }: { client: ChatClient }) {
  const [session, setSession] = useState<Session>()
  const [notice, setNotice] = useState<string>()
  const logout = useCallback(() => {
    setNotice(undefined)
    setSession(undefined)
  }, [])

  useEffect(() => {
    if (!session) return
    const { closed } = session
    function disconnected() {
      setNotice(loginNotice(closed.reason, '连接已断开，请重新登录。'))
      setSession(undefined)
    }
    const close = () => {
      closed.removeEventListener('abort', disconnected)
      session.close()
    }
    const leave = () => { close(); logout() }
    if (closed.aborted) disconnected()
    else closed.addEventListener('abort', disconnected)
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      close()
    }
  }, [session, logout])

  return session
    ? <Avatars.Provider value={session.avatars}>
        <InboxView session={session} onLogout={logout} />
      </Avatars.Provider>
    : <Login client={client} notice={notice} onLogin={setSession} />
}

type ListState =
  | { status: 'loading' | 'error' }
  | { status: 'ready', items: readonly Conversation[] }

function threadPreview(draft: Draft | undefined, last?: Message | Conversation['preview'], hasHistory?: boolean) {
  if (draft?.text) return '［草稿］' + draft.text
  if (draft?.attachments.length) return '［草稿］附件 ' + draft.attachments[0].file.name
  if (!last) return hasHistory ? '已有消息' : '暂无消息'
  const preview = last.file ? '［文件］' + last.file.name : last.text
  if ('state' in last && last.state !== 'sending') return '［待重试］' + preview
  return preview
}

function FriendNoticeBar({ notices }: { notices: NonNullable<Session['friendNotices']> }) {
  const notice = useSyncExternalStore(notices.subscribe, notices.current)
  if (!notice) return null
  const { sender, message } = notice
  return (
    <div className="friend-notice" role="status" aria-label="好友申请通知" aria-atomic="true">
      <Avatar person={sender} />
      <div className="summary">
        <strong><bdi title={sender.name}>{sender.name}</bdi> 请求添加好友</strong>
        <span title={message}>{message}</span>
      </div>
      <button className="icon" aria-label="关闭好友申请通知" onClick={notices.dismiss}><X /></button>
    </div>
  )
}

const localConnection = { online: () => true, subscribe: () => () => {} }

function InboxView({ session, onLogout }: { session: Session, onLogout: () => void }) {
  const { contacts, connection = localConnection } = session
  const account = useSyncExternalStore(connection.subscribe, () => session.account)
  const online = useSyncExternalStore(connection.subscribe, connection.online)
  const [list, setList] = useState<ListState>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [directory, setDirectory] = useState(false)
  const [query, setQuery] = useState('')
  const [choice, setSelected] = useState<number | { application: number } | 'deleted' | 'profile'>()
  const profile = choice === 'profile'
  const selection = choice === 'deleted' ? undefined : choice
  const selected = typeof selection === 'number' ? selection : undefined
  const applicantId = typeof selection === 'object' ? selection.application : undefined
  const [expanded, setExpanded] = useState(false)
  const [showApplications, setShowApplications] = useState(false)
  const applications = useApplications(session)
  const application = applications.entries.find(item => item.sender.id === applicantId)
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  // 草稿销毁时才取消在途请求。切换私聊不会清除后台上传。
  const uploads = useRef(new Set<UploadTask>())
  useLayoutEffect(() => {
    const next = new Set(Object.values(drafts).flatMap(draft => draft.attachments))
    for (const item of uploads.current) if (!next.has(item)) item.discard()
    uploads.current = next
  }, [drafts])
  useLayoutEffect(() => () => {
    for (const item of uploads.current) item.discard()
  }, [])

  const [opening, setOpening] = useState<'pending' | 'error'>()
  const visit = useRef(0)

  useEffect(() => {
    let current = true
    const update = (items: readonly Conversation[]) => {
      setList({ status: 'ready', items })
      // 1044 可能在断线时丢失，重连快照同样要清理已隐藏私聊的草稿。
      setDrafts(previous => {
        const ids = Object.keys(previous)
        if (!ids.length) return previous
        const present = new Set(items.map(item => item.id))
        const removed = ids.map(Number).filter(id => !present.has(id))
        if (!removed.length) return previous
        const remaining = { ...previous }
        for (const id of removed) delete remaining[id]
        return remaining
      })
    }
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
  const totalUnread = items.reduce((sum, item) => sum + (item.unread ?? 0), 0)
  const filtered = items.filter(item => matches(item.peer))
  const active = filtered.find(item => item.id === selected) ?? filtered[0]
  const showPeople = expanded || !!query.trim()
  const defaultPerson = showPeople && choice === undefined ? people[0] : undefined
  const person = applicantId !== undefined ? application?.linked :
    selected !== undefined ? people.find(contact => contact.id === selected) : defaultPerson
  const related = items.find(item => item.peer.id === person?.id)
  const label = directory ? '联系人' : '会话'
  // 搜索区会展示远程结果，避免同时给出本地列表的空状态。
  const showLocalList = !session.searchUser || !query.trim() || (directory ? people : filtered).length > 0
  const visible = useSyncExternalStore(watchVisibility,
    () => !document.hidden && (selection !== undefined || !narrow()?.matches))
  const narrowDetail = useSyncExternalStore(watchVisibility, () => selection !== undefined && !!narrow()?.matches)
  const notice = session.friendNotices && <FriendNoticeBar notices={session.friendNotices} />
  const peerId = profile ? undefined : directory ? person?.id : active?.peer.id

  useLayoutEffect(() => {
    // 重新登录时，原联系人或申请可能已经不在列表中。窄屏也要退出详情。
    if (directory && selected !== undefined && !contacts.some(peer => peer.id === selected)) {
      setQuery('')
      setSelected('deleted')
    }
    if (applicantId !== undefined && applications.state === 'ready' && !application) setSelected(undefined)
  }, [directory, selected, contacts, applicantId, application, applications.state])

  useLayoutEffect(() => {
    setOpening(undefined)
    if (visible && online && peerId && list.status === 'ready') void session.refreshFriend?.(peerId)
    return () => { visit.current++ }
  }, [session, directory, peerId, selection, visible, online, list.status])

  async function openChat() {
    if (!person) return
    if (!session.openChat) {
      if (related) switchList(false, related.id)
      return
    }
    if (!online || opening === 'pending' || !canMessage(person)) return
    const current = visit.current
    setOpening('pending')
    try {
      const id = await session.openChat(person.id)
      if (current === visit.current) switchList(false, id)
    } catch {
      if (current === visit.current) setOpening('error')
    }
  }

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
    <main className={selection === undefined ? 'inbox' : 'inbox opened'}>
      <Sidebar session={session} unread={totalUnread} pending={applications.pending}
        online={online} directory={directory}
        profile={profile} openProfile={() => { setQuery(''); setSelected('profile') }}
        switchList={switchList} onLogout={onLogout} />
      <aside aria-label={label + '列表'}>
        <h1 className="sr-only">{label}</h1>
        <UserSearch session={session} label={label} query={query} selected={selected}
          ready={online && list.status === 'ready'} change={search} enterChat={id => switchList(false, id)} />
        {!narrowDetail && notice}
        {choice === 'deleted' && <div className="deleted-contact" role="status">已删除联系人</div>}
        <div className="threads">
          {directory && !query.trim() && (
            <>
              <GroupLabel title="新的朋友" expanded={showApplications} count={applications.pending}
                toggle={() => setShowApplications(!showApplications)} />
              {showApplications && <NewFriends list={applications} selected={applicantId}
                retry={online ? session.applications?.retry : undefined} choose={id => setSelected({ application: id })} />}
              <GroupLabel title="联系人" expanded={expanded} toggle={() => setExpanded(!expanded)} />
            </>
          )}
          {!directory && list.status === 'loading' && <p role="status">正在加载会话…</p>}
          {!directory && online && list.status === 'error' && (
            <div className="notice" role="alert">
              会话加载失败
              <button onClick={() => setAttempt(attempt + 1)}>重新加载</button>
            </div>
          )}
          {showLocalList && (directory ? showPeople && !people.length : list.status === 'ready' && !filtered.length) && (
            <div className="notice" role="status">
              <Inbox />{(directory ? contacts : items).length ? '没有匹配的' + label : '暂无' + label}
            </div>
          )}
          {directory ? showPeople && people.map(peer => (
            <button key={peer.id} className="thread contact" aria-current={!application && person?.id === peer.id}
              onClick={() => setSelected(peer.id)}>
              <Avatar person={peer} />
              <span className="summary">
                <strong>{peer.name}</strong>
                {peer.handle && <span className="sr-only">@{peer.handle}</span>}
              </span>
            </button>
          )) : filtered.map(({ id, peer, messages, preview, hasHistory, unread }) => {
            // 重连或历史只到中间页时，缓存里的末条可能早于会话快照。
            const tail = messages.at(-1)
            const last = preview && (!tail || (typeof tail.id === 'number' && tail.id < preview.id))
              ? preview : tail
            return (
              <button key={id} className="thread" aria-current={!profile && id === active.id}
                onClick={() => setSelected(id)}>
                <span className="portrait">
                  <Avatar person={peer} />
                  {!!unread && <span className="unread" aria-label={unread + ' 条未读'}>
                    {unread > 99 ? '99+' : unread}
                  </span>}
                </span>
                <span className="summary">
                  <strong>{peer.name}</strong>
                  <span>{threadPreview(drafts[id], last, hasHistory)}</span>
                </span>
                {last?.time && <time>{last.time}</time>}
              </button>
            )
          })}
        </div>
      </aside>
      {narrowDetail && notice}
      {profile ? (
        <ProfilePage session={session} online={online} back={back} />
      ) : directory && application && !person ? (
        <section className="chat details" aria-label="申请详情">
          <header>
            <button className="icon back" aria-label="返回联系人列表" onClick={back}><ArrowLeft /></button>
            <h2>申请详情</h2>
          </header>
          <div className="profile">
            <ContactIdentity person={applicantProfile(application)} />
            <ApplicationDetails key={application.sender.id} item={application} session={session}
              ready={online && applications.state === 'ready' && list.status === 'ready'} />
          </div>
        </section>
      ) : directory && person ? (
        <section className="chat details">
          <header>
            <button className="icon back" aria-label="返回联系人列表" onClick={back}><ArrowLeft /></button>
            <h2>联系人资料</h2>
          </header>
          <div className="profile">
            <ContactIdentity person={person}>
              {(session.updateRemark || session.deleteFriend) && <ContactMenu key={person.id} person={person}
                session={session} online={online && list.status === 'ready'}
                onDeleted={() => {
                  setQuery('')
                  setSelected('deleted')
                }}
                onSaved={() => {
                  // 新备注可能不再匹配原来的搜索，保留正在查看的联系人。
                  if (query) switchList(true, person.id)
                }} />}
            </ContactIdentity>
            {session.applyFriend && !canMessage(person) && (
              <FriendRequest key={person.id} user={person} session={session} readd
                ready={online && list.status === 'ready'} />
            )}
            {list.status === 'ready' && person.relation !== 'inactive' && ((related || session.openChat) ? (
              <div className="actions">
                <button className="open-chat" onClick={openChat}
                  disabled={!online || opening === 'pending' || !canMessage(person)}>
                  {opening === 'pending' ? '正在打开…' : session.messaging ? '发消息' : '查看会话'}
                </button>
                <button className="voice" disabled title="语音聊天暂未开放">语音聊天</button>
                <button className="video" disabled title="视频聊天暂未开放">视频聊天</button>
              </div>
            ) : <div className="no-thread">尚未建立会话</div>)}
            {online && <RelationNotice peer={person} session={session} profile />}
            {online && opening === 'error' && canMessage(person) &&
              <div className="sync" role="alert">无法打开会话，请重试</div>}
          </div>
        </section>
      ) : !directory && active ? (
        <Chat key={selected === active.id ? selected : 'first-' + active.id} account={account} thread={active} back={back}
          session={session} online={online} visible={visible}
          draft={drafts[active.id] ?? emptyDraft} edit={value => setDrafts(prev => ({ ...prev, [active.id]: value }))} />
      ) : (
        <section className="placeholder"><MessageCircle />请选择{label}</section>
      )}
    </main>
  )
}

function ContactIdentity({ person, children }: { person: Account, children?: React.ReactNode }) {
  const sex = person.sex ?? 0
  return (
    <div className="identity">
      <Avatar person={person} />
      <div>
        <div className="profile-name">
          <h3>{person.name}</h3>
          <span className="sex" data-sex={sex}>
            <span className="sr-only">性别</span>{['未知', '男', '女'][sex]}
          </span>
          {children}
        </div>
        {(person.publicName || person.handle) && (
          <dl>
            {person.publicName && <><dt>名字</dt><dd>{person.publicName}</dd></>}
            {person.handle && <><dt>LightChat ID</dt><dd>{person.handle}</dd></>}
          </dl>
        )}
      </div>
    </div>
  )
}

function RelationNotice({ peer, session, profile = false }: { peer: Account, session: Session, profile?: boolean }) {
  if (canMessage(peer)) return null
  if (peer.relation === 'checking') return <div className="sync" role="status">正在核对好友关系…</div>
  return (
    <div className="sync" role={profile && peer.relation === 'inactive' ? 'status' : 'alert'}>
      {peer.relation === 'inactive' ? '好友关系已失效，无法发送消息' : '好友关系查询失败'}
      <button onClick={() => session.refreshFriend?.(peer.id)}>重新检查</button>
    </div>
  )
}

interface ChatProps {
  account: Account
  thread: Conversation
  session: Session
  online: boolean
  visible: boolean
  back: () => void
  draft: Draft
  edit: (value: Draft) => void
}

function Download({ task, online }: { task: DownloadTask, online: boolean }) {
  const { state, offset } = useSyncExternalStore(task.subscribe, task.current)
  const loading = state === 'loading'
  const paused = state === 'paused'
  const busy = state === 'choosing' || state === 'pausing' || state === 'saving'
  const done = state === 'saved' || state === 'submitted'
  const failed = state === 'failed' || state === 'saveError'
  const progress = Math.floor(100 * offset / task.file.size) + '%'
  const status = {
    ready: '', choosing: '选择保存位置…', loading: '下载中 ' + progress, pausing: '正在暂停…',
    paused: '已暂停 ' + progress, saving: '正在保存…', failed: '下载失败', saveError: '保存失败',
    saved: '已下载', submitted: '已交给浏览器下载',
  }[state]
  const action = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    // 气泡在底部展开时露出状态行。用户已滚去读别处时不改变阅读位置。
    const button = action.current
    const bubble = button?.closest('.file-bubble')
    const history = bubble?.closest('.history')
    if (!button || !bubble || !history || state === 'ready') return
    const viewport = history.getBoundingClientRect()
    const target = button.getBoundingClientRect()
    const hidden = bubble.getBoundingClientRect().bottom - viewport.bottom
    if (target.top < viewport.bottom && target.bottom > viewport.top && hidden > 0) {
      history.scrollTop += Math.ceil(hidden) + 6
    }
  }, [state])
  return (
    <div className="file-download">
      <button ref={action} disabled={busy || (!online && !loading)}
        onClick={() => loading ? task.pause() : void task.start()}>
        {loading ? '暂停下载' : paused ? '继续下载' : done ? '再次下载' : failed ? '重试下载' : '下载'}
      </button>
      {(loading || paused || state === 'pausing' || state === 'failed') &&
        <progress aria-label="下载进度" value={offset} max={task.file.size} />}
      {status && (
        <span role={failed ? 'alert' : 'status'}>
          {status}
          {(paused || state === 'failed') && <button onClick={() => task.reset()}>取消</button>}
        </span>
      )}
    </div>
  )
}

function Delivery({ message, threadId, messaging, canRetry }: {
  message: Message, threadId: number, messaging?: Messaging, canRetry: boolean
}) {
  if (!('state' in message)) {
    return <span className="sent" title="已发送"><span className="sr-only">已发送</span></span>
  }
  if (message.state === 'sending') return '发送中…'
  return (
    <>
      <span>{message.state === 'timeout' ? '确认超时' : '发送失败'}</span>
      <button disabled={!canRetry} onClick={() => messaging?.retry(threadId, message.id)}>重试</button>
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

function Chat({ account, thread, session, online, visible, back, draft, edit }: ChatProps) {
  const { messaging } = session
  const { peer, messages } = thread
  const history = useHistoryWindow(thread, visible)
  useEffect(() => {
    if (!visible || !messaging) return
    messaging.view(thread.id)
    return () => messaging.view()
  }, [visible, messaging, thread.id])

  useEffect(() => {
    if (visible && history.following && thread.sync === 'ready' && thread.unread && thread.latestId) {
      messaging?.markRead(thread.id, thread.latestId)
    }
  }, [visible, history.following, messaging, thread.id, thread.sync, thread.unread, thread.latestId, messages])

  return (
    <section className="chat" aria-label={`与${peer.name}的对话`}>
      <header>
        <button className="icon back" aria-label="返回会话列表" onClick={back}><ArrowLeft /></button>
        <h2>{peer.name}</h2>
      </header>
      {online && <RelationNotice peer={peer} session={session} />}
      {thread.sync === 'loading' && !messages.length && <div className="sync" role="status">正在同步消息…</div>}
      {(thread.sync === 'error' || thread.sync === 'readError') && (
        <div className="sync" role="alert">
          {thread.sync === 'error' ? '历史消息加载失败' : '已读状态更新失败'}
          <button onClick={() => messaging?.view(thread.id)}>重新同步</button>
        </div>
      )}
      <div className="history" {...history.props} role="log" aria-label="消息记录">
        {!messages.length && thread.sync !== 'loading' && thread.sync !== 'error' && (
          <div className="empty">{thread.hasHistory ? '历史消息尚未加载' : '暂无消息记录'}</div>
        )}
        {history.rows.map(message => (
          <div className={message.mine ? 'message mine' : 'message'} key={message.id}>
            <Avatar person={message.mine ? account : peer} />
            <div>
              <div className="sender">
                <span>{message.mine ? account.name : peer.name}</span>
                <time>{message.time}</time>
              </div>
              <div className="bubble">
                {message.file ? (
                  <div className="file-bubble" role="group" aria-label={'文件 ' + message.file.name}>
                    <div>
                      <bdi>{message.file.name}</bdi>
                      <small>{message.file.size < 1024 ? message.file.size + ' B' : fileSize(message.file.size)}</small>
                    </div>
                    {!message.mine && session.downloads &&
                      <Download task={session.downloads.task(peer.id, message.id, message.file)} online={online} />}
                  </div>
                ) : <p>{message.text}</p>}
                {message.mine && (
                  <div className="delivery">
                    <Delivery canRetry={online && canMessage(peer)} message={message}
                      threadId={thread.id} messaging={messaging} />
                  </div>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
      <Composer draft={draft} edit={edit} upload={session.uploadFile} online={online} active={canMessage(peer)}
        send={messaging && ((text, files) => {
          if (!messaging.send(thread.id, text, files)) return false
          history.follow()
          return true
        })} />
    </section>
  )
}
