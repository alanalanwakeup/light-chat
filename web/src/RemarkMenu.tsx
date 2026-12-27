import { useRef, useState, type FormEvent } from 'react'
import { friendTextProblem, type Account } from './client'
import { Popup } from './Tools'

interface RemarkMenuProps {
  person: Account
  online: boolean
  save(value: string): Promise<void>
  onSaved(): void
}

export function RemarkMenu({ person, online, save, onSaved }: RemarkMenuProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const inactive = person.relation === 'inactive'
  const disabled = !online || pending || (person.relation !== undefined && person.relation !== 'active')
  const problem = inactive ? '好友关系已失效，无法修改备注'
    : person.relation === 'error' ? '好友关系查询失败，请取消后重新检查'
    : error

  function edit() {
    if (disabled || !input.current || !dialog.current) return
    setError('')
    input.current.value = person.remark ?? ''
    dialog.current.showModal()
    input.current.select()
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (disabled || !input.current) return
    const value = input.current.value.trim()
    const invalid = friendTextProblem(value)
    if (invalid) {
      setError(invalid)
      input.current.focus()
      return
    }
    setError('')
    setPending(true)
    try {
      await save(value)
      dialog.current?.close()
      onSaved()
    } catch {
      setError('修改备注失败，请重试')
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      {!inactive && <Popup label="更多操作" icon="profile-more" disabled={disabled}>
        {close => <button onClick={() => { close(); edit() }}>修改备注</button>}
      </Popup>}
      <dialog className="remark" ref={dialog} aria-label="修改备注"
        onCancel={event => { if (pending) event.preventDefault() }}>
        <form onSubmit={submit}>
          <h4>修改备注</h4>
          <label>备注<input ref={input} autoComplete="off" disabled={pending} onChange={() => setError('')} /></label>
          {!online ? <p role="status">正在重连，请稍后重试</p>
            : problem && <p role="alert">{problem}</p>}
          <div>
            <button type="submit" disabled={disabled}>{pending ? '保存中…' : '确定'}</button>
            <button type="button" disabled={pending} onClick={() => dialog.current?.close()}>取消</button>
          </div>
        </form>
      </dialog>
    </>
  )
}
