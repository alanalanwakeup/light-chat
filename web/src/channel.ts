import { SessionReplaced } from './client'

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

// 旧协议没有请求序号。查询、建聊、好友申请、审批与修改备注共用一个队列，超时关闭连接并拒绝该连接上排队的请求。
export class Channel {
  private readonly lifetime = new AbortController()
  private pending?: Pending
  private tail?: Promise<Body>
  private heartbeat?: number
  private deadline?: number
  permanent = false
  readonly closed = this.lifetime.signal
  // 跨节点通知可能在服务端绑定会话之后、1006 之前到达。
  private earlyRequests: Body[] = []
  // 1015 需要会话快照，避免 1026 覆盖刚收到的私聊。
  private earlyApprovals: Body[] = []
  private onApproval = (body: Body) => { this.earlyApprovals.push(body) }
  private onFriendRequest = (body: Body) => { this.earlyRequests.push(body) }
  onText?: (id: 1018 | 1019, body: Body) => void

  constructor(private socket: WebSocket, private uid: number) {
    socket.onclose = socket.onerror = () => this.close()
    socket.onmessage = event => {
      try {
        const { id, body } = object(JSON.parse(event.data))
        if (this.closed.aborted) return
        if (id === 1011) return this.onFriendRequest(object(body))
        if (id === 1015) return this.onApproval(object(body))
        if (id === 1018 || id === 1019) return this.onText?.(id, object(body))
        if (id === 1024 && this.deadline !== undefined) {
          if (object(body).error !== 0) return this.close()
          window.clearTimeout(this.deadline)
          this.deadline = undefined
          return
        }
        if (id === 1021) {
          const notice = object(body)
          return this.close(notice.error === 0 && notice.uid === this.uid ? new SessionReplaced() : 'protocol')
        }
        if (!this.pending || id !== this.pending.reply) return this.close('protocol')
        this.pending.resolve(object(body))
      } catch {
        this.close('protocol')
      }
    }
  }

  listenForFriendRequests(receive: (body: Body) => void) {
    this.onFriendRequest = receive
    for (const body of this.earlyRequests) receive(body)
    this.earlyRequests = []
  }

  listenForApprovals(receive: (body: Body) => void) {
    this.onApproval = receive
    for (const body of this.earlyApprovals) receive(body)
    this.earlyApprovals = []
  }

  // 1024 独立分发，等待历史或已读应答时也能检测连接。
  startHeartbeat() {
    this.heartbeat = window.setInterval(() => {
      if (this.deadline !== undefined) return this.close()
      try {
        this.send(1023, { fromuid: this.uid })
        this.deadline = window.setTimeout(() => this.close(), 10000)
      } catch {
        this.close()
      }
    }, 20000)
  }

  close(reason?: SessionReplaced | 'protocol') {
    if (this.closed.aborted) return
    this.permanent = reason !== undefined
    window.clearInterval(this.heartbeat)
    window.clearTimeout(this.deadline)
    this.lifetime.abort(reason)
    this.pending?.reject()
    this.onText = undefined
    this.onFriendRequest = () => {}
    this.earlyRequests = []
    this.onApproval = () => {}
    this.earlyApprovals = []
    const socket = this.socket
    socket.onopen = socket.onerror = socket.onclose = socket.onmessage = null
    socket.close()
  }

  send(id: number, body: Body) {
    if (this.socket.readyState !== WebSocket.OPEN || this.closed.aborted) throw new Error()
    this.socket.send(JSON.stringify({ id, body }))
  }

  request(id: number, body: Body): Promise<Body> {
    const run = () => this.exchange(id, body)
    const reply = this.tail ? this.tail.then(run) : run()
    this.tail = reply
    const clear = () => { if (this.tail === reply) this.tail = undefined }
    reply.then(clear, clear)
    return reply
  }

  private exchange(id: number, body: Body): Promise<Body> {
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
