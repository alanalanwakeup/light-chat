import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { friendTextProblem, type Account, type Session } from './client'
import { Popup } from './Tools'

interface ContactMenuProps {
  person: Account
  online: boolean
  session: Session
  onDeleted(): void
  onSaved(): void
}

export function ContactMenu({ person, online, session, onSaved, onDeleted }: ContactMenuProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [action, setAction] = useState<'remark' | 'delete'>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const deleting = action === 'delete'
  const title = deleting ? '删除联系人' : '修改备注'
  const inactive = person.relation === 'inactive'
  const disabled = !online || pending || (person.relation !== undefined && person.relation !== 'active')
  const problem = inactive ? '好友关系已失效'
    : person.relation === 'error' ? '好友关系查询失败，请取消后重新检查'
    : error

  useLayoutEffect(() => {
    const modal = dialog.current
    if (!modal) return
    if (!action) {
      if (modal.open) modal.close()
      return
    }
    if (!modal.open) {
      modal.showModal()
      if (input.current) {
        input.current.value = person.remark ?? ''
        input.current.select()
      }
    }
    if (action === 'delete' && !pending) cancel.current?.focus()
  }, [action, pending, person.remark])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (disabled || !action) return
    const value = input.current?.value.trim() ?? ''
    if (!deleting) {
      const invalid = friendTextProblem(value)
      if (invalid) {
        setError(invalid)
        input.current?.focus()
        return
      }
    }
    setError('')
    setPending(true)
    try {
      if (deleting) await session.deleteFriend!(person.id)
      else await session.updateRemark!(person.id, value)
      setAction(undefined)
      if (deleting) onDeleted()
      else onSaved()
    } catch {
      setError(deleting ? '删除联系人失败，请稍后重试' : '修改备注失败，请重试')
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      {!inactive && <Popup label="更多操作" icon="profile-more" disabled={disabled}>
        {close => <>
          {session.updateRemark && <button onClick={() => { close(); setError(''); setAction('remark') }}>修改备注</button>}
          {session.deleteFriend && <button onClick={() => { close(); setError(''); setAction('delete') }}>删除联系人</button>}
        </>}
      </Popup>}
      <dialog className="remark" ref={dialog} aria-label={title} aria-describedby={deleting ? 'delete-message' : undefined}
        onCancel={event => {
          event.preventDefault()
          if (!pending) setAction(undefined)
        }}>
        <form onSubmit={submit}>
          <h4>{title}</h4>
          {deleting
            ? <p id="delete-message">将联系人“<bdi>{person.name}</bdi>”删除，同时隐藏与该联系人的私聊入口。</p>
            : <label>备注<input ref={input} autoComplete="off" disabled={pending} onChange={() => setError('')} /></label>}
          {!online ? <p role="status">正在重连，请稍后重试</p>
            : problem && <p role="alert">{problem}</p>}
          <div className="dialog-actions">
            <button type="submit" className={deleting ? 'delete' : undefined} disabled={disabled}>
              {pending ? deleting ? '删除中…' : '保存中…' : '确定'}
            </button>
            <button ref={cancel} type="button" disabled={pending} onClick={() => setAction(undefined)}>取消</button>
          </div>
        </form>
      </dialog>
    </>
  )
}
