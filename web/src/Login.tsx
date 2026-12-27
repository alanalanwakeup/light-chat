import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Eye, EyeOff, LockKeyhole, Mail, Sparkles } from 'lucide-react'
import type { Session, ChatClient, Credentials } from './client'
import { previewSession } from './preview'
import mark from './mark.svg'

interface Props {
  client: ChatClient
  notice?: string
  onLogin: (session: Session) => void
}

function validate({ email, password }: Credentials) {
  if (!email) return '请输入邮箱地址'
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return '请输入有效的邮箱地址'
  if (!password.trim()) return '请输入密码'
}

export function Login({ client, notice, onLogin }: Props) {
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
    } catch {
      if (controller.signal.aborted) return
      setPassword('')
      setVisible(false)
      setError('登录失败，请检查账号信息或稍后重试。')
      setPending(false)
    } finally {
      request.current = null
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    void submit({ email: email.trim(), password })
  }

  return (
    <main className="login">
      <div className="landscape">
        <div className="brand"><img src={mark} alt="" />LightChat</div>
      </div>
      <form noValidate aria-busy={pending} onSubmit={handleSubmit} onChange={() => setError(undefined)}>
        <h1>欢迎回来</h1>
        <p className="subtitle">请使用 LightChat 测试账号登录。</p>

        <label htmlFor="email">邮箱</label>
        <div className="field">
          <Mail />
          <input id="email" type="email" autoComplete="off" placeholder="请输入邮箱地址"
            value={email} onChange={e => setEmail(e.target.value)} disabled={pending} />
        </div>
        <label htmlFor="password">密码</label>
        <div className="field">
          <LockKeyhole />
          <input id="password" type={visible ? 'text' : 'password'} autoComplete="off"
            placeholder="请输入密码" value={password} onChange={e => setPassword(e.target.value)}
            disabled={pending} />
          <button type="button" className="icon" aria-label={visible ? '隐藏密码' : '显示密码'}
            onClick={() => setVisible(!visible)}>
            {visible ? <EyeOff /> : <Eye />}
          </button>
        </div>

        {error && <p role="alert">{error}</p>}
        <button type="submit" className="primary" disabled={pending}>
          {pending ? '登录中…' : <>登录<ArrowRight /></>}
        </button>
        <div className="divider">或</div>
        <button type="button" className="demo" disabled={pending} onClick={() => onLogin(previewSession())}>
          <Sparkles />体验离线演示
        </button>
      </form>
    </main>
  )
}
