import { validFile, type FileInfo } from './attachments'
import type { Body } from './channel'

type FetchChunk = (path: string, message: number, signal: AbortSignal) => Promise<Body>
type PickerWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
}

interface Snapshot {
  state: 'ready' | 'choosing' | 'loading' | 'pausing' | 'paused' | 'saving' | 'failed' | 'saveError' | 'saved' | 'submitted'
  offset: number
}

export function suggestedName(name: string) {
  const safe = name.replace(/[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '_').trim().replace(/[. ]+$/, '')
  if (!safe) return 'download.bin'
  return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(safe) ? '_' + safe : safe
}

function decode(reply: Body, file: FileInfo, offset: number) {
  const count = Math.min(16 * 1024, file.size - offset)
  if (reply.error !== 0 || reply.file_id !== file.id || reply.offset !== offset ||
      reply.file_size !== file.size || reply.complete !== (offset + count === file.size) ||
      typeof reply.data !== 'string' || reply.data.length !== Math.ceil(count / 3) * 4) throw new Error()
  const data = atob(reply.data)
  if (data.length !== count || btoa(data) !== reply.data) throw new Error()
  return Uint8Array.from(data, char => char.charCodeAt(0))
}

// 不支持保存选择器时，完整收齐后交给浏览器下载，无法获知用户是否最终保存。
function submit(name: string, parts: BlobPart[]) {
  const link = document.createElement('a')
  link.download = name
  link.href = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }))
  try {
    link.click()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
}

export class DownloadTask {
  private snapshot: Snapshot = { state: 'ready', offset: 0 }
  private listeners = new Set<() => void>()
  private controller = new AbortController()
  private writing = false
  private writer?: FileSystemWritableFileStream
  private parts: BlobPart[] = []

  constructor(readonly peer: number, private message: number, readonly file: FileInfo, private fetchChunk: FetchChunk) {}

  current = () => this.snapshot
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private update(state: Snapshot['state'], offset = 0) {
    this.snapshot = { state, offset }
    for (const listener of this.listeners) listener()
  }

  private release() {
    void this.writer?.abort().catch(() => {})
    this.writer = undefined
    this.parts = []
  }

  discard() {
    this.controller.abort()
    this.release()
  }

  pause() {
    if (this.controller.signal.aborted || this.snapshot.state !== 'loading') return
    const { offset } = this.snapshot
    // 写入无法单独撤回。等本块写完后再开放继续，避免重复追加。
    if (this.writing) return this.update('pausing', offset)
    this.controller.abort()
    this.controller = new AbortController()
    this.update('paused', offset)
  }

  reset() {
    if (this.snapshot.state !== 'failed' && this.snapshot.state !== 'paused') return
    this.release()
    this.update('ready')
  }

  async start() {
    const { state } = this.snapshot
    const { signal } = this.controller
    if (signal.aborted || state === 'loading' || state === 'choosing' ||
        state === 'pausing' || state === 'saving' || !validFile(this.file)) return
    const name = suggestedName(this.file.name)
    const continuing = state === 'failed' || state === 'paused'
    let offset = continuing ? this.snapshot.offset : 0
    if (!continuing) {
      const browser = window as PickerWindow
      if (browser.showSaveFilePicker) {
        this.update('choosing')
        try {
          const handle = await browser.showSaveFilePicker({ suggestedName: name })
          if (signal.aborted) return
          this.writer = await handle.createWritable()
          if (signal.aborted) return this.release()
        } catch (error) {
          if (!signal.aborted) this.update(error instanceof DOMException && error.name === 'AbortError' ? 'ready' : 'saveError')
          return
        }
      }
    }

    this.update('loading', offset)
    try {
      while (offset < this.file.size) {
        let bytes
        try {
          const path = '/file/download/chunk?file_id=' + this.file.id + '&offset=' + offset
          const reply = await this.fetchChunk(path, this.message, signal)
          if (signal.aborted) return
          bytes = decode(reply, this.file, offset)
        } catch {
          // 只保留成功写入的前缀，重试不重新选择文件。
          if (!signal.aborted) this.update('failed', offset)
          return
        }
        if (this.writer) {
          this.writing = true
          try {
            await this.writer.write(bytes)
          } finally {
            this.writing = false
          }
        } else {
          this.parts.push(bytes)
        }
        if (signal.aborted) return
        offset += bytes.length
        if (this.snapshot.state === 'pausing') return this.update('paused', offset)
        if (offset < this.file.size) this.update('loading', offset)
      }
      this.update('saving', offset)
      if (this.writer) {
        await this.writer.close()
        this.writer = undefined
        if (!signal.aborted) this.update('saved', offset)
      } else {
        submit(name, this.parts)
        this.parts = []
        this.update('submitted', offset)
      }
    } catch {
      this.release()
      if (!signal.aborted) this.update('saveError')
    }
  }
}

// 按服务端消息号隔离任务。切换私聊只卸载气泡，删除联系人或退出才释放下载。
export class Downloads {
  private tasks = new Map<number, DownloadTask>()

  constructor(private fetchChunk: FetchChunk) {}

  task(peer: number, message: number, file: FileInfo) {
    let task = this.tasks.get(message)
    if (!task) {
      task = new DownloadTask(peer, message, file, this.fetchChunk)
      this.tasks.set(message, task)
    }
    return task
  }

  retain(contacts: readonly { id: number }[]) {
    const peers = new Set(contacts.map(contact => contact.id))
    for (const [id, task] of this.tasks) {
      if (peers.has(task.peer)) continue
      task.discard()
      this.tasks.delete(id)
    }
  }
}
