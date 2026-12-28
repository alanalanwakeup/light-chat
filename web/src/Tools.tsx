import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Session } from './client'
import { Avatar } from './Avatar'

export function Popup({ label, icon, children, disabled }: {
  label: string, icon: string, disabled?: boolean, children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (anchor.current && !anchor.current.contains(event.target as Node)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <div ref={anchor} className="popup" onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }}>
      <button ref={trigger} disabled={disabled} aria-label={label} title={label} aria-expanded={open}
        className={icon} onClick={() => setOpen(!open)} />
      {open && !disabled && <div className="popup-content">{children(() => setOpen(false))}</div>}
    </div>
  )
}

export function ApplicationBadge({ count }: { count: number }) {
  if (!count) return null
  return <span className="apply-count" aria-label={count + ' 条待处理好友申请'}>{count > 99 ? '99+' : count}</span>
}

interface SidebarProps {
  unread: number
  pending: number
  session: Session
  online: boolean
  directory: boolean
  profile: boolean
  openProfile(): void
  switchList: (contacts: boolean) => void
  onLogout: () => void
}

export function Sidebar({
  session, online, directory, unread, pending, profile, openProfile, switchList, onLogout,
}: SidebarProps) {
  const { account, demo } = session
  const status = demo ? '离线演示' : online ? '已连接' : '正在重连…'
  return (
    <div className="sidebar">
      <footer title={account.name + ' · ' + status}>
        <Avatar person={account} />
        <span className="sr-only">{account.name}</span>
        <span aria-live="polite" className={online ? 'sr-only' : 'reconnecting'}>{status}</span>
      </footer>
      <nav aria-label="切换列表">
        <button className="chats" aria-pressed={!profile && !directory} title="会话" aria-label="会话"
          aria-description={unread ? '共 ' + unread + ' 条未读消息' : undefined} onClick={() => switchList(false)}>
          {unread > 0 && (
            <span className="chat-count" aria-hidden="true" style={{ width: unread < 10 ? 18 : unread < 100 ? 24 : 30 }}>
              {unread > 99 ? '99+' : unread}
            </span>
          )}
        </button>
        <button className="people" aria-pressed={!profile && directory} title="联系人" aria-label="联系人"
          onClick={() => switchList(true)}>
          <ApplicationBadge count={pending} />
        </button>
      </nav>
      <Popup label="账号设置" icon="settings">
        {close => (
          <>
            <strong>{account.name}</strong>
            {account.handle && <span>LightChat ID　{account.handle}</span>}
            <span>{status}</span>
            {session.updateProfile && <button onClick={() => { close(); openProfile() }}>个人信息</button>}
            <button onClick={onLogout}>退出登录</button>
          </>
        )}
      </Popup>
    </div>
  )
}

const faces = ['🙂', '😄', '😂', '😊', '😍', '🤔', '😅', '😭', '👍', '👏', '🤝', '🙏', '❤️', '🎉', '🌹', '☕']

export function ComposerTools({ insert, choose, disabled }: {
  insert: (text: string) => void, choose: () => void, disabled?: boolean
}) {
  return (
    <div className="tools">
      <Popup label="表情" icon="smile" disabled={disabled}>
        {close => faces.map(face => (
          <button key={face} onClick={() => { close(); insert(face) }}>{face}</button>
        ))}
      </Popup>
      <button disabled={disabled} className="files" aria-label="添加附件" title="添加附件" onClick={choose} />
    </div>
  )
}
