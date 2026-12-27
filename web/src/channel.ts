export type Body = Record<string, unknown>

export function object(value: unknown): Body {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
  return value as Body
}

type Pending = {
  reply: number
  resolve: (body: Body) => void
  reject: () => void
}

// 旧协议没有请求序号。登录和会话分页串行进行，超时后关闭整条连接，避免迟到的响应串入新请求。
export class Channel {
  private readonly lifetime = new AbortController()
  private pending?: Pending
  private heartbeat?: number
  private deadline?: number
  permanent = false
  readonly closed = this.lifetime.signal
  onText?: (id: 1018 | 1019, body: Body) => void

  constructor(private socket: WebSocket) {
    socket.onclose = socket.onerror = () => this.close()
    socket.onmessage = event => {
      try {
        const { id, body } = object(JSON.parse(event.data))
        if (id === 1018 || id === 1019) return this.onText?.(id, object(body))
        if (id === 1024 && this.deadline !== undefined) {
          if (object(body).error !== 0) return this.close()
          window.clearTimeout(this.deadline)
          this.deadline = undefined
          return
        }
        if (id === 1021 || !this.pending || id !== this.pending.reply) return this.close(true)
        this.pending.resolve(object(body))
      } catch {
        this.close(true)
      }
    }
  }

  // 1024 独立分发，等待历史或已读应答时也能检测连接。
  startHeartbeat(uid: number) {
    this.heartbeat = window.setInterval(() => {
      if (this.deadline !== undefined) return this.close()
      try {
        this.send(1023, { fromuid: uid })
        this.deadline = window.setTimeout(() => this.close(), 10000)
      } catch {
        this.close()
      }
    }, 20000)
  }

  close(permanent = false) {
    if (this.closed.aborted) return
    this.permanent = permanent
    window.clearInterval(this.heartbeat)
    window.clearTimeout(this.deadline)
    this.lifetime.abort()
    this.pending?.reject()
    this.onText = undefined
    const socket = this.socket
    socket.onopen = socket.onerror = socket.onclose = socket.onmessage = null
    socket.close()
  }

  send(id: number, body: Body) {
    if (this.socket.readyState !== WebSocket.OPEN || this.closed.aborted) throw new Error()
    this.socket.send(JSON.stringify({ id, body }))
  }

  request(id: number, body: Body): Promise<Body> {
    return new Promise((resolve, reject) => {
      if (this.closed.aborted || this.pending) return reject(new Error())
      const timer = window.setTimeout(() => this.close(), 15000)
      const finish = () => {
        window.clearTimeout(timer)
        this.pending = undefined
      }
      this.pending = {
        reply: id + 1,
        resolve: data => { finish(); resolve(data) },
        reject: () => { finish(); reject(new Error()) },
      }
      const send = () => {
        this.socket.onopen = null
        try {
          this.send(id, body)
        } catch {
          this.close()
        }
      }
      if (this.socket.readyState === WebSocket.CONNECTING) this.socket.onopen = send
      else send()
    })
  }
}
