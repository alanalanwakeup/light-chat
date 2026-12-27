import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ChevronRight } from 'lucide-react'
import { Avatar } from './Avatar'
import { AvatarEditor } from './AvatarEditor'
import { HandleError, normalizeHandle, profileNameProblem, type ProfileEdit, type Session } from './client'

const titles = { name: '名字', handle: 'LightChat ID', sex: '性别' }
type Field = keyof typeof titles
type PageProps = { session: Session, online: boolean, back(): void }
const sexes = ['未知', '男', '女']

export function ProfilePage({ session, online, back }: PageProps) {
  const { account } = session
  const [field, setField] = useState<Field | 'avatar'>()
  return (
    <section className="self-profile" aria-label="个人信息">
      <div className="profile-title">
        <button className="icon back" aria-label="返回列表" onClick={back}><ArrowLeft /></button>
        <h2>个人信息</h2>
      </div>
      <button className="info-row portrait-row" onClick={() => setField('avatar')}>
        头像<Avatar person={account} /><ChevronRight aria-hidden="true" />
      </button>
      <button className="info-row" disabled={!online} onClick={() => setField('name')}>
        名字<bdi>{account.name}</bdi><ChevronRight aria-hidden="true" />
      </button>
      <button className="info-row" disabled={!online} onClick={() => setField('handle')}>
        LightChat ID<bdi>{account.handle}</bdi><ChevronRight aria-hidden="true" />
      </button>
      <button className="info-row" disabled={!online} onClick={() => setField('sex')}>
        性别<bdi>{sexes[account.sex ?? 0]}</bdi><ChevronRight aria-hidden="true" />
      </button>
      {!online && !field && <p role="status">正在重连，请稍后重试</p>}
      {field === 'avatar' ? <AvatarEditor session={session} online={online} back={() => setField(undefined)} /> :
        field && <ProfileEditor session={session} online={online} field={field} back={() => setField(undefined)} />}
    </section>
  )
}

function ProfileEditor({ session, online, field, back }: PageProps & { field: Field }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const editingId = field === 'handle'
  const [text, setText] = useState(editingId ? session.account.handle ?? '' : session.account.name)
  const [sex, setSex] = useState(session.account.sex ?? 0)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const title = titles[field]
  const next = session.account.nextHandleDate
  // 与 Qt 一样按本地日期预判，最终以服务端为准。
  const limited = editingId && !!next && Date.now() < Date.parse(next + 'T00:00:00')

  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    if (input.current?.readOnly) cancel.current?.focus()
    else input.current?.select()
    return () => modal.close()
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!online || pending || limited || !session.updateProfile) return
    let edit: ProfileEdit
    if (field === 'sex') {
      edit = { sex }
    } else {
      const handle = editingId ? normalizeHandle(text) : ''
      const problem = editingId
        ? (handle ? '' : 'LightChat ID 只能包含小写字母和数字，长度为 8-12')
        : profileNameProblem(text)
      if (problem) {
        setError(problem)
        input.current?.focus()
        return
      }
      edit = editingId ? { handle } : { name: text.trim() }
    }
    setPending(true)
    setError('')
    try {
      await session.updateProfile(edit)
      back()
    } catch (reason) {
      setError(reason instanceof HandleError ? reason.message : '资料保存失败，请重试')
    } finally {
      setPending(false)
    }
  }

  return (
    <dialog className="remark" ref={dialog} aria-label={title} onCancel={event => {
      event.preventDefault()
      if (!pending) back()
    }}>
      <form onSubmit={submit}>
        <h4>{title}</h4>
        {field === 'sex' ? (
          <select aria-label={title} value={sex} disabled={pending} onChange={e => {
            setSex(e.target.selectedIndex as 0 | 1 | 2)
            setError('')
          }}>
            {sexes.map((label, value) => <option key={value} value={value}>{label}</option>)}
          </select>
        ) : (
          <input ref={input} aria-label={title} autoComplete="off" value={limited ? session.account.handle : text}
            autoCapitalize={editingId ? 'none' : undefined} spellCheck={editingId ? false : undefined}
            aria-describedby={editingId ? 'id-limit' : undefined} readOnly={limited} disabled={pending}
            onChange={e => { setText(e.target.value); setError('') }} />
        )}
        {editingId && <p id="id-limit">
          LightChat ID 一年内只能修改一次{limited && <><br />下次可修改日期：{next}</>}
        </p>}
        {!online ? <p role="status">正在重连，请稍后重试</p> : !limited && error && <p role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="submit" disabled={!online || pending || limited}>{pending ? '保存中…' : '确定'}</button>
          <button type="button" ref={cancel} disabled={pending} onClick={back}>取消</button>
        </div>
      </form>
    </dialog>
  )
}
