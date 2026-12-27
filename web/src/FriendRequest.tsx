import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { Avatar } from './Avatar'
import { friendTextProblem, type Account, type Session } from './client'

interface FriendRequestProps {
  user: Account
  session: Session
  ready: boolean
  readd?: boolean
}

export function FriendRequest({ user, session, ready, readd = false }: FriendRequestProps) {
  const [state, setState] = useState<'sent' | 'friends'>()
  const friends = state === 'friends' || session.contacts.some(p => p.id === user.id && p.relation === 'active')
  const dialog = session.applyFriend && !state && !friends && (
    <FriendDialog user={user} ready={ready} readd={readd} defaultMessage={'我是 ' + session.account.name}
      send={async (name, text) => {
        const result = await session.applyFriend!(user.id, text, name)
        if (readd && result === 'friends') {
          // 对方可能已在填写期间通过。由关系查询确认，不能凭 1010 解锁聊天。
          await session.refreshFriend?.(user.id)
          return
        }
        setState(result)
      }} />
  )
  if (readd) {
    if (state !== 'sent') return dialog
    return user.relation === 'inactive' && <div className="apply-status" role="status">好友申请已发送</div>
  }

  return (
    <>
      <div className="lookup-user" role="status">
        <Avatar person={user} />
        <div>
          <strong>{user.name}</strong>
          <div>LightChat ID {user.handle}</div>
          <div>{friends ? '你们已经是好友' : state === 'sent' ? '好友申请已发送' : '还不是好友'}</div>
        </div>
      </div>
      {dialog && <div className="apply-action">{dialog}</div>}
    </>
  )
}

export function FriendDialog({ user, ready, defaultMessage, readd = false, send }: {
  user: Account
  ready: boolean
  defaultMessage?: string
  readd?: boolean
  send(remark: string, message: string): Promise<void>
}) {
  const approval = defaultMessage === undefined
  // 切回页面时会重新核对关系。保留打开的表单，确认仍是单向好友后才能提交。
  const checking = readd && user.relation !== 'inactive'
  const blocked = !ready ? '正在重连，请稍后重试'
    : !checking ? ''
    : user.relation === 'error' ? '好友关系查询失败，请取消后重新检查' : '正在核对好友关系，请稍候'
  const titleId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const message = useRef<HTMLInputElement>(null)
  const remark = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  // 联系人显示名可能是旧备注，重新申请只用对方公开的名字。
  const defaultRemark = user.publicName ?? (readd ? '' : user.name)

  // 沿用 Qt 查到陌生人就打开申请框的操作，只有明确确认才写入。
  function edit() {
    if (!dialog.current || dialog.current.open || !remark.current) return
    setError('')
    if (message.current) message.current.value = defaultMessage ?? ''
    remark.current.value = defaultRemark
    dialog.current.showModal()
    const first = message.current ?? remark.current
    first.focus()
  }

  useLayoutEffect(() => { if (!approval && !readd) edit() }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (blocked || pending || !remark.current) return
    const text = message.current?.value.trim() || defaultMessage?.trim() || ''
    const name = remark.current.value.trim() || defaultRemark.trim()
    const invalidMessage = !approval && friendTextProblem(text, '验证消息')
    const invalidRemark = name ? friendTextProblem(name) : '请填写备注'
    if (invalidMessage || invalidRemark) {
      setError(invalidMessage || invalidRemark)
      const field = invalidMessage && message.current ? message.current : remark.current
      field.focus()
      return
    }
    setError('')
    setPending(true)
    try {
      await send(name, text)
      dialog.current?.close()
    } catch {
      setError(approval ? '验证失败，请重试' : '申请发送失败，请重试')
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      {!checking && (
        <button className={approval || readd ? 'friend-action' : undefined} disabled={!ready || pending} onClick={edit}>
          {approval ? '前往验证' : readd ? '重新添加到通讯录' : '添加好友'}
        </button>
      )}
      <dialog className={approval ? 'friend-request approval' : 'friend-request'} ref={dialog} aria-labelledby={titleId}
        onCancel={event => { if (pending) event.preventDefault() }}>
        <form onSubmit={submit} autoComplete="off" onChange={() => setError('')}>
          <h4 id={titleId}>{approval ? '通过好友验证' : '申请添加好友'}</h4>
          {!approval && <label>验证消息<input ref={message} disabled={pending} placeholder={defaultMessage} /></label>}
          <label>备注名<input ref={remark} disabled={pending} placeholder={defaultRemark || '备注'} /></label>
          {blocked ? <p role="status">{blocked}</p>
            : error && <p role="alert">{error}</p>}
          <div>
            <button type="submit" disabled={!!blocked || pending}>
              {pending ? (approval ? '验证中…' : '发送中…') : '确认'}
            </button>
            <button type="button" disabled={pending} onClick={() => dialog.current?.close()}>取消</button>
          </div>
        </form>
      </dialog>
    </>
  )
}
