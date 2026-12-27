import { useEffect, useRef, useState, type FormEvent } from 'react'
import { accountProblem, validCodeEmail, type ChatClient } from './client'

export type AccountAction = '注册' | '忘记密码'

interface Props {
  action: AccountAction
  client: ChatClient
  initialEmail: string
  back(address?: string): void
}

function PasswordRow({ label, value, update, disabled }: {
  label: string
  value: string
  update(value: string): void
  disabled: boolean
}) {
  const [visible, setVisible] = useState(false)
  const id = label === '确认密码' ? 'confirm-password' : 'new-password'
  return <div className="login-row">
    <label htmlFor={id}>{label}</label>
    <input id={id} type={visible ? 'text' : 'password'} autoComplete="new-password"
      placeholder={label === '确认密码' ? '请再次输入密码' : '6 至 15 位'} disabled={disabled}
      value={value} onChange={e => update(e.target.value)} />
    <button type="button" className="show-entry" disabled={disabled} onClick={() => setVisible(!visible)}
      aria-label={(visible ? '隐藏' : '显示') + label}>{visible ? '隐藏' : '显示'}</button>
  </div>
}

const problems = {
  expired: '验证码已失效，请重新获取',
  wrong: '验证码错误，请重新输入',
  identity: 'LightChat ID 与邮箱不匹配',
  duplicate: '该邮箱已注册，请返回登录',
  mismatch: '两次输入的密码不一致',
}

export function EmailCode({ action, client, initialEmail, back }: Props) {
  const signup = action === '注册'
  const [name, setName] = useState('')
  const [handle, setHandle] = useState('')
  const [email, setEmail] = useState(initialEmail)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const [pending, setPending] = useState<'sending' | 'submitting'>()
  const [remaining, setRemaining] = useState(0)
  const [returnIn, setReturnIn] = useState(0)
  const request = useRef<AbortController | null>(null)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => () => {
    request.current?.abort()
    window.clearInterval(timer.current)
  }, [])

  function countDown(seconds: number, tick: (left: number) => void) {
    window.clearInterval(timer.current)
    const until = Date.now() + seconds * 1000
    tick(seconds)
    timer.current = window.setInterval(() => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000))
      if (!left) window.clearInterval(timer.current)
      tick(left)
    }, 1000)
  }

  async function getCode() {
    if (pending || remaining) return
    const address = email.trim()
    if (!validCodeEmail(address)) {
      setError('邮箱地址不正确')
      return
    }

    const controller = new AbortController()
    request.current = controller
    setError('')
    setSent(false)
    setPending('sending')
    countDown(10, setRemaining)
    try {
      const result = await client.requestCode(address, controller.signal)
      if (controller.signal.aborted) return
      if (result === 'cooldown') setError('验证码获取过于频繁，请稍后再试')
      else setSent(true)
    } catch {
      if (!controller.signal.aborted) setError('验证码获取失败，请稍后重试')
    } finally {
      if (!controller.signal.aborted) setPending(undefined)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (pending) return
    setSent(false)
    const fields = { email: email.trim(), password, code: code.trim() }
    const input = signup ? { ...fields, name: name.trim(), confirm } : { ...fields, handle: handle.trim() }
    const problem = accountProblem(input)
    if (problem) return setError(problem)

    const controller = new AbortController()
    request.current = controller
    setPending('submitting')
    setError('')
    try {
      const result = 'name' in input
        ? await client.register(input, controller.signal)
        : await client.resetPassword(input, controller.signal)
      if (controller.signal.aborted) return
      if (result === 'wrong' || result === 'expired') setCode('')
      if (result !== 'created' && result !== 'reset') return setError(problems[result])
      setPassword('')
      setConfirm('')
      setCode('')
      const address = input.email
      countDown(5, left => left ? setReturnIn(left) : back(address))
    } catch {
      if (!controller.signal.aborted) setError(signup ? '注册失败，请稍后重试' : '重置密码失败，请稍后重试')
    } finally {
      if (!controller.signal.aborted) setPending(undefined)
    }
  }

  const layout = signup ? 'login email-code' : 'login email-code reset-password'
  if (returnIn) return (
    <main className={layout}>
      <h1>{signup ? '注册成功' : '重置成功'}</h1>
      <p role="status">{returnIn} 秒后返回登录</p>
      <button className="login-button" onClick={() => back(email.trim())}>返回登录</button>
    </main>
  )

  const submitting = pending === 'submitting'
  const progress = signup ? '正在提交注册…' : '正在提交重置请求…'
  return (
    <main className={layout}>
      <form noValidate onSubmit={submit} aria-busy={!!pending} onChange={() => setError('')}>
        <h1>{action}</h1>
        <div className="login-notice">
          {error && <span role="alert">{error}</span>}
          {sent && <span role="status">验证码已发送到邮箱，请注意查收</span>}
          {pending && <span role="status">{submitting ? progress : '正在发送验证码…'}</span>}
        </div>
        <div className="login-row">
          <label htmlFor="account-name">{signup ? '名字' : 'LightChat ID'}</label>
          <input id="account-name" autoComplete="off" autoFocus={!signup}
            placeholder={signup ? '请输入名字' : '请输入 LightChat ID'} disabled={submitting}
            value={signup ? name : handle}
            onChange={e => signup ? setName(e.target.value) : setHandle(e.target.value)} />
        </div>
        <div className="login-row">
          <label htmlFor="code-email">邮箱</label>
          <input id="code-email" type="email" autoComplete="off" value={email} disabled={!!pending}
            onKeyDown={e => {
              if (!signup && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void getCode()
              }
            }}
            placeholder="请输入邮箱" onChange={e => {
              setEmail(e.target.value)
              setCode('')
              setSent(false)
            }} />
        </div>
        {signup && <>
          <PasswordRow label="密码" value={password} update={setPassword} disabled={submitting} />
          <PasswordRow label="确认密码" value={confirm} update={setConfirm} disabled={submitting} />
        </>}
        <div className="login-row">
          <label htmlFor="email-code">验证码</label>
          <input id="email-code" autoComplete="one-time-code" value={code} placeholder="请输入验证码"
            disabled={submitting} onChange={e => setCode(e.target.value)} />
          <button type="button" className="login-button" disabled={!!pending || remaining > 0}
            onClick={getCode}>
            {remaining || '获取'}
          </button>
        </div>
        {!signup && <PasswordRow label="新密码" value={password} update={setPassword} disabled={submitting} />}
        <button type="submit" className="login-button" disabled={!!pending}>
          {signup ? '确认注册' : '确认'}
        </button>
        <button type="button" className="login-button" disabled={submitting} onClick={() => back()}>返回登录</button>
      </form>
    </main>
  )
}
