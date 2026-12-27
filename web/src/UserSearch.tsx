import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, Search, X } from 'lucide-react'
import { FriendRequest } from './FriendRequest'
import type { Account, SearchResult, Session } from './client'

interface UserSearchProps {
  session: Session
  label: string
  query: string
  selected?: number
  ready: boolean
  change(value: string): void
  enterChat(threadId: number): void
}

type Result = 'pending' | 'missing' | 'self' | 'failed' | 'openFailed' | Account

export function UserSearch({ session, label, query, selected, ready, change, enterChat }: UserSearchProps) {
  const [result, setResult] = useState<Result>()
  const revision = useRef(0)
  const key = query.trim()
  const addHint = session.applyFriend ? '请先搜索要添加的用户' : '添加好友暂未开放'
  const pending = result === 'pending'

  // 搜索和建聊都可能晚于下一次操作。即使改回同一个搜索词，旧结果也不能接管页面。
  useLayoutEffect(() => {
    setResult(undefined)
  }, [session, query, selected, label])

  useLayoutEffect(() => {
    // 断线撤销在途查询，但保留打开的申请表单，重连后由用户决定是否重试。
    if (!ready) setResult(old => typeof old === 'object' ? old : undefined)
    return () => { revision.current++ }
  }, [session, query, selected, label, ready])

  async function lookup() {
    if (!ready || !key || pending || !session.searchUser) return
    const current = revision.current
    setResult('pending')
    let match: SearchResult
    try {
      match = await session.searchUser(key)
    } catch {
      if (current === revision.current) setResult('failed')
      return
    }
    if (current !== revision.current) return
    if (match.kind === 'stranger') return setResult(match.user)
    if (match.kind !== 'friend') return setResult(match.kind)

    try {
      if (!session.openChat) throw new Error()
      const id = await session.openChat(match.id)
      if (current === revision.current) enterChat(id)
    } catch {
      if (current === revision.current) setResult('openFailed')
    }
  }

  return (
    <>
      <div className="search">
        <div>
          <input aria-label={'搜索' + label} placeholder="搜索" value={query}
            onChange={e => change(e.target.value)} onKeyDown={e => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter') void lookup()
              if (e.key === 'Escape') change('')
            }} />
          {query && <button className="icon" aria-label="清空搜索" onClick={() => change('')}><X /></button>}
        </div>
        <button className="add" disabled title={addHint} aria-label={addHint} />
      </div>
      {session.searchUser && key && (
        <div className="lookup">
          <button disabled={!ready || pending} onClick={lookup} title="查找完整 LightChat ID 或用户编号">
            <Search aria-hidden="true" />
            {pending ? '正在查找…' : '查找 LightChat ID'}
            <ChevronRight aria-hidden="true" />
          </button>
          {result === 'self' && <p role="status">不能添加自己</p>}
          {result === 'missing' && <p role="status">无法找到该用户</p>}
          {result === 'failed' && <p role="alert">查找失败，请重试</p>}
          {result === 'openFailed' && <p role="alert">无法打开会话，请重试</p>}
          {typeof result === 'object' && (
            <FriendRequest key={result.id} user={result} session={session} ready={ready} />
          )}
        </div>
      )}
    </>
  )
}
