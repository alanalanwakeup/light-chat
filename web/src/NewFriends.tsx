import { useMemo, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Avatar } from './Avatar'
import { FriendDialog } from './FriendRequest'
import type { Account, ApplicationList, FriendApplication, Session } from './client'
import { ApplicationBadge } from './Tools'

const empty: ApplicationList = { state: 'ready', entries: [] }
const offline = { subscribe: () => () => {}, current: () => empty, retry: () => {} }

export function useApplications({ applications = offline, contacts }: Session) {
  const list = useSyncExternalStore(applications.subscribe, applications.current)
  return useMemo(() => {
    const byId = new Map(contacts.map(person => [person.id, person]))
    const entries = list.entries.map(entry => {
      const contact = byId.get(entry.sender.id)
      // 服务端已核对双向关系。联系人查询中或失败都不应改变申请状态。
      const linked = entry.added && contact?.relation !== 'inactive' ? contact : undefined
      return { ...entry, contact, linked }
    })
    const pending = list.state === 'ready' ? entries.filter(item => !item.added).length : 0
    return { entries, pending, state: list.state }
  }, [list, contacts])
}

export function GroupLabel({ title, expanded, toggle, count = 0 }: {
  title: '新的朋友' | '联系人'
  expanded: boolean
  toggle: () => void
  count?: number
}) {
  const Arrow = expanded ? ChevronDown : ChevronRight
  return (
    <button className="group-label" aria-expanded={expanded} onClick={toggle}
      aria-label={title === '联系人' ? '联系人分组' : title}>
      <Arrow size={16} aria-hidden="true" />{title}
      <ApplicationBadge count={count} />
    </button>
  )
}

type ApplicationItem = FriendApplication & { linked?: Account, contact?: Account }

export function NewFriends({ list, retry, selected, choose }: {
  list: ReturnType<typeof useApplications>
  retry?: () => void
  selected?: number
  choose(id: number): void
}) {
  return (
    <div role="group" aria-label="好友申请列表">
      {list.state === 'loading' && <div className="group-hint" role="status">正在加载好友申请…</div>}
      {list.state === 'error' && (
        <div className="group-hint" role="alert">
          好友申请加载失败
          <button onClick={retry} disabled={!retry} aria-label="重新加载好友申请">重试</button>
        </div>
      )}
      {list.state === 'ready' && !list.entries.length &&
        <div className="group-hint" role="status">暂无好友申请</div>}
      {list.entries.map(({ sender, linked, message, added }) => (
        <button key={sender.id} className="thread application" aria-current={sender.id === selected}
          onClick={() => choose(sender.id)}>
          <Avatar person={linked ?? sender} />
          <span className="summary">
            <strong>{linked?.name ?? sender.name}</strong>
            {message && <span>{message}</span>}
          </span>
          <span className="apply-status" data-added={added}>{added ? '已添加' : '等待验证'}</span>
        </button>
      ))}
    </div>
  )
}

export function applicantProfile({ sender, contact }: ApplicationItem) {
  const remark = contact?.remark?.trim()
  return { ...sender, publicName: remark ? sender.publicName ?? sender.name : undefined, name: remark || sender.name }
}

export function ApplicationDetails({ item, session, ready }: {
  item: ApplicationItem
  session: Session
  ready: boolean
}) {
  return (
    <>
      <dl className="apply-details">
        <dt>验证消息</dt><dd>{item.message || '请求添加你为好友'}</dd>
        <dt>来源</dt><dd>好友验证</dd>
      </dl>
      {!item.added && session.approveFriend ? (
        <FriendDialog user={item.sender} ready={ready} send={name => session.approveFriend!(item.sender.id, name)} />
      ) : (
        <div className="apply-status" data-added={item.added}>{item.added ? '已添加' : '等待验证'}</div>
      )}
    </>
  )
}
