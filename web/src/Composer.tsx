import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { FileArchive, FileSpreadsheet, FileText, X } from 'lucide-react'
import { appendFiles, droppedFiles, emptyDraft, fileSize, type Draft, type FileInfo } from './attachments'
import type { UploadFile, UploadTask } from './uploads'
import { textProblem } from './messages'
import { ComposerTools } from './Tools'

function FilePreview({ file }: { file: File }) {
  const [source, setSource] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (failed || !(/\.(bmp|gif|jpe?g|png|tiff?|webp|avif|svg)$/i.test(file.name) || file.type.startsWith('image/'))) return
    const url = URL.createObjectURL(file)
    setSource(url)
    return () => URL.revokeObjectURL(url)
  }, [file, failed])

  if (source && !failed) {
    return <img src={source} alt={file.name} loading="lazy" draggable={false} onError={() => setFailed(true)} />
  }
  const Icon = /\.(zip|rar|7z|tar|gz)$/i.test(file.name) ? FileArchive :
    /\.(csv|xls|xlsx)$/i.test(file.name) ? FileSpreadsheet : FileText
  return (
    <div className="file-info">
      <Icon aria-hidden="true" size={40} strokeWidth={1.4} />
      <div><bdi>{file.name}</bdi><span>{fileSize(file.size)}</span></div>
    </div>
  )
}

function Transfer({ item, upload, enabled, sending }: {
  item: UploadTask, upload: UploadFile, enabled: boolean, sending: boolean
}) {
  const { state, offset } = useSyncExternalStore(item.subscribe, item.current)
  const { name, size } = item.file
  if (state === 'complete') return <div className="transfer" role="status">已上传，未发送</div>
  const paused = state === 'paused'
  if (state === 'uploading' || paused) return (
    <div className="transfer">
      <progress aria-label={name + ' 上传进度'} max={size} value={offset} />
      <span>{paused && '已暂停 '}{Math.floor(100 * offset / size)}%</span>
      <button disabled={paused && !enabled} onClick={() => paused ? item.resume(upload) : item.pause()}
        aria-label={(paused ? '继续上传 ' : '暂停上传 ') + name}>{paused ? '继续' : '暂停'}</button>
    </div>
  )
  const failed = state === 'failed'
  return (
    <div className="transfer">
      {failed && <span role="alert">上传失败</span>}
      <button disabled={!enabled || sending} onClick={() => void item.start(upload)}
        aria-label={(failed ? '重试上传 ' : '上传 ') + name}>{failed ? '重试' : '上传'}</button>
    </div>
  )
}

interface Props {
  upload?: UploadFile
  draft: Draft
  edit: (value: Draft) => void
  online: boolean
  active: boolean
  send?: (text: string, files?: readonly FileInfo[]) => boolean
}

export function Composer({ draft, edit, online, active, send, upload }: Props) {
  const { text, attachments } = draft
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const nextCaret = useRef<number | null>(null)
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const problem = send && textProblem(text)
  const subscribe = useCallback((notify: () => void) => {
    const releases = attachments.map(item => item.subscribe(notify))
    return () => { for (const release of releases) release() }
  }, [attachments])
  const paused = useSyncExternalStore(subscribe, () => attachments.some(item => item.current().state === 'paused'))
  const canSend = online && active && !!send && !draft.sending && !paused && !problem &&
    (attachments.length ? !!upload : !!text.trim())

  function insertEmoji(value: string) {
    if (!input.current) return
    const { selectionStart, selectionEnd } = input.current
    nextCaret.current = selectionStart + value.length
    edit({ ...draft, text: text.slice(0, selectionStart) + value + text.slice(selectionEnd) })
  }

  // 受控输入框的值统一由 React 写入，提交更新后再恢复选区和焦点。
  useLayoutEffect(() => {
    if (nextCaret.current === null || !input.current) return
    input.current.focus()
    input.current.setSelectionRange(nextCaret.current, nextCaret.current)
    nextCaret.current = null
  })

  async function submit() {
    if (!canSend || !send) return
    setError('')
    if (attachments.length) {
      if (!upload) return
      // 关联原私聊的 edit 和 send。中途移除任一附件会使这次提交失效。
      edit({ ...draft, sending: true })
      for (const item of attachments) {
        await item.start(upload)
        if (attachments.some(entry => entry.discarded)) return
        if (item.current().state !== 'complete') return edit(draft)
      }
      const files = attachments.map(({ id, file }) => ({ id, name: file.name, size: file.size }))
      if (!send(text, files)) return edit(draft)
    } else if (!send(text)) return
    edit(emptyDraft)
    input.current?.focus()
  }

  function add(files: (File | null)[]) {
    if (draft.sending) return
    const result = appendFiles(attachments, files)
    setError(result.error)
    if (result.attachments.length !== attachments.length) edit({ ...draft, attachments: result.attachments })
    // 文件选择框关闭时还会恢复焦点，等这一轮事件处理结束再回到草稿。
    queueMicrotask(() => input.current?.focus())
  }

  function remove(id: string) {
    edit({ ...draft, sending: false, attachments: attachments.filter(item => item.id !== id) })
    setError('')
    input.current?.focus()
  }

  return (
    <div className={dragging ? 'composer dragging' : 'composer'}
      onDragOver={event => {
        event.preventDefault()
        const files = Array.from(event.dataTransfer.types).includes('Files')
        event.dataTransfer.dropEffect = files ? 'copy' : 'none'
        setDragging(files)
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setDragging(false)
      }}
      onDrop={event => {
        event.preventDefault()
        setDragging(false)
        const files = droppedFiles(event.dataTransfer)
        if (files.length) add(files)
      }}>
      <ComposerTools disabled={draft.sending} insert={insertEmoji} choose={() => picker.current?.click()} />
      <input ref={picker} disabled={draft.sending} type="file" hidden multiple aria-label="选择附件" onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (files.length) add(files)
      }} />
      {attachments.length > 0 && (
        <ul className="attachments" aria-label="附件预览">
          {attachments.map(item => (
            <li key={item.id} title={item.file.name + ' · ' + fileSize(item.file.size)}>
              <FilePreview file={item.file} />
              <button className="remove" aria-label={'移除附件 ' + item.file.name}
                onClick={() => remove(item.id)}><X size={14} /></button>
              {upload && <Transfer item={item} upload={upload} enabled={active && online} sending={!!draft.sending} />}
            </li>
          ))}
        </ul>
      )}
      <textarea ref={input} readOnly={draft.sending} aria-label="消息草稿" rows={2} value={text}
        onChange={event => { setError(''); edit({ ...draft, text: event.target.value }) }}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          if (!event.repeat) submit()
        }} />
      {error && <div className="sync" role="alert">{error}</div>}
      <div className="send">
        {!online ? <span role="status">正在重连，草稿已保留</span>
          : problem ? <span role="alert">{problem}</span>
          : paused ? <span role="status">{draft.sending ? '上传已暂停，继续后发送' : '请继续上传或移除已暂停的附件'}</span>
          : draft.sending ? <span role="status">正在上传，完成后发送</span>
          : attachments.length ? <span role="status">{upload && send ? '发送时自动上传附件' : '附件仅供预览'}</span>
          : <span>{send ? 'Enter 发送，Shift + Enter 换行' : '当前仅可编辑草稿'}</span>}
        <button disabled={!canSend} onClick={submit} aria-label="发送消息">发送</button>
      </div>
    </div>
  )
}
