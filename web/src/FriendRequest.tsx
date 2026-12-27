import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Avatar } from './Avatar'
import { friendTextProblem, type Account, type Session } from './client'

interface FriendRequestProps {
  user: Account
  session: Session
  ready: boolean
}

export function FriendRequest({ user, session, ready }: FriendRequestProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const message = useRef<HTMLInputElement>(null)
  const remark = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [state, setState] = useState<'pending' | 'sent' | 'friends'>()
  const pending = state === 'pending'
  const defaultMessage = '我是 ' + session.account.name
  // 搜索结果的显示名可能已回退到 ID，不能把它当作对方的公开名字。
  const defaultRemark = user.publicName ?? user.name

  // 沿用 Qt 查到陌生人就打开申请框的操作，只有明确确认才写入。
  function edit() {
    if (!dialog.current || dialog.current.open || !message.current || !remark.current) return
    setError('')
    message.current.value = defaultMessage
    remark.current.value = defaultRemark
    dialog.current.showModal()
    message.current.focus()
  }

  useLayoutEffect(edit, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!session.applyFriend || !ready || pending || !message.current || !remark.current) return
    const text = message.current.value.trim() || defaultMessage.trim()
    const name = remark.current.value.trim() || defaultRemark.trim()
    const invalidMessage = friendTextProblem(text, '验证消息')
    const invalidRemark = name ? friendTextProblem(name) : '请填写备注'
    if (invalidMessage || invalidRemark) {
      setError(invalidMessage || invalidRemark)
      const field = invalidMessage ? message.current : remark.current
      field.focus()
      return
    }
    setError('')
    setState('pending')
    try {
      const result = await session.applyFriend(user.id, text, name)
      dialog.current?.close()
      setState(result)
    } catch {
      setState(undefined)
      setError('申请发送失败，请重试')
    }
  }

  const profile = (
    <div className="lookup-user" role="status">
      <Avatar person={user} />
      <div>
        <strong>{user.name}</strong>
        <div>LightChat ID {user.handle}</div>
        <div>{state === 'sent' ? '好友申请已发送' : state === 'friends' ? '你们已经是好友' : '还不是好友'}</div>
      </div>
    </div>
  )
  if (!session.applyFriend || state === 'sent' || state === 'friends') return profile

  return (
    <>
      {profile}
      <div className="apply-action">
        <button disabled={!ready || pending} onClick={edit}>添加好友</button>
        <dialog className="friend-request" ref={dialog} aria-labelledby="request-title"
          onCancel={event => { if (pending) event.preventDefault() }}>
          <form onSubmit={submit} autoComplete="off" onChange={() => setError('')}>
            <h4 id="request-title">申请添加好友</h4>
            <label>验证消息<input ref={message} disabled={pending} placeholder={defaultMessage} /></label>
            <label>备注名<input ref={remark} disabled={pending} placeholder={defaultRemark || '备注'} /></label>
            {!ready ? <p role="status">正在重连，请稍后重试</p>
              : error && <p role="alert">{error}</p>}
            <div>
              <button type="submit" disabled={!ready || pending}>{pending ? '发送中…' : '确认'}</button>
              <button type="button" disabled={pending} onClick={() => dialog.current?.close()}>取消</button>
            </div>
          </form>
        </dialog>
      </div>
    </>
  )
}
