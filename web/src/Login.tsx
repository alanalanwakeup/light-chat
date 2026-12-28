import { useEffect, useRef, useState, type FormEvent } from 'react'
import { SessionReplaced, type Session, type ChatClient, type Credentials } from './client'
import { EmailCode, type AccountAction } from './EmailCode'
import { previewSession } from './preview'
import picture from './qt/figure_mainwindow.jpg'

interface Props {
  client: ChatClient
  notice?: string
  onLogin: (session: Session) => void
}

export function loginNotice(reason: unknown, fallback: string) {
  return reason instanceof SessionReplaced ? '账号已在别处登录，请重新登录。' : fallback
}

function validate({ email, password }: Credentials) {
  if (!email) return '请输入邮箱地址'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return '请输入有效的邮箱地址'
  if (!password.trim()) return '请输入密码'
}

export function Login({ client, notice, onLogin }: Props) {
  const [action, setAction] = useState<AccountAction>()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [visible, setVisible] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState(notice)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  async function submit(credentials: Credentials) {
    if (pending) return
    const problem = validate(credentials)
    setError(problem)
    if (problem) return

    setPending(true)
    const controller = new AbortController()
    request.current = controller
    try {
      const session = await client.login(credentials, controller.signal)
      if (controller.signal.aborted) return session.close()
      onLogin(session)
    } catch (reason) {
      if (controller.signal.aborted) return
      setPassword('')
      setVisible(false)
      setError(loginNotice(reason, '登录失败，请检查账号信息或稍后重试。'))
      setPending(false)
    } finally {
      request.current = null
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    void submit({ email: email.trim(), password })
  }

  function open(target: AccountAction) {
    setPassword('')
    setVisible(false)
    setError(undefined)
    setAction(target)
  }

  if (action) {
    return <EmailCode client={client} action={action} initialEmail={email} back={address => {
      if (address) setEmail(address)
      setAction(undefined)
    }} />
  }

  return (
    <main className="login">
      <h1 className="sr-only">登录 LightChat</h1>
      <form noValidate aria-busy={pending} onSubmit={handleSubmit} onChange={() => setError(undefined)}>
        <div className="login-notice">{error && <span role="alert">{error}</span>}</div>
        <img src={picture} className="login-picture" alt="" />
        <div className="login-row">
          <label htmlFor="email">邮箱</label>
          <input id="email" type="email" autoComplete="off" value={email}
            onChange={e => setEmail(e.target.value)} disabled={pending} />
        </div>
        <div className="login-row">
          <label htmlFor="password">密码</label>
          <input id="password" type={visible ? 'text' : 'password'} autoComplete="off"
            value={password} onChange={e => setPassword(e.target.value)} disabled={pending} />
        </div>
        <div className="login-options">
          <button type="button" onClick={() => setVisible(!visible)}>{visible ? '隐藏密码' : '显示密码'}</button>
          <button type="button" disabled={pending} onClick={() => open('忘记密码')}>忘记密码</button>
        </div>
        <button type="submit" className="login-button" disabled={pending}>
          {pending ? '登录中…' : '登录'}
        </button>
        <button type="button" className="login-button" disabled={pending} onClick={() => open('注册')}>注册</button>
        <button type="button" className="login-demo" disabled={pending} onClick={() => onLogin(previewSession())}>
          体验离线演示
        </button>
      </form>
    </main>
  )
}
