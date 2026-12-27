import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FileArchive, FileSpreadsheet, FileText, X } from 'lucide-react'
import { appendFiles, droppedFiles, emptyDraft, fileSize, type Draft } from './attachments'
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

interface Props {
  draft: Draft
  edit: (value: Draft) => void
  online: boolean
  active: boolean
  send?: (text: string) => boolean
}

export function Composer({ draft, edit, online, active, send }: Props) {
  const { text, attachments } = draft
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const nextCaret = useRef<number | null>(null)
  const [error, setError] = useState('')
  const [dragging, setDragging] = useState(false)
  const problem = send && textProblem(text)
  // 上传与文件消息接通前，不能静默丢下附件、只提交文字。
  const canSend = online && active && !!send && !!text.trim() && !problem && !attachments.length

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

  function submit() {
    if (!canSend || !send(text)) return
    edit(emptyDraft)
    setError('')
    input.current?.focus()
  }

  function add(files: (File | null)[]) {
    const result = appendFiles(attachments, files)
    setError(result.error)
    if (result.attachments.length !== attachments.length) edit({ ...draft, attachments: result.attachments })
    // 文件选择框关闭时还会恢复焦点，等这一轮事件处理结束再回到草稿。
    queueMicrotask(() => input.current?.focus())
  }

  function remove(id: number) {
    edit({ ...draft, attachments: attachments.filter(item => item.id !== id) })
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
      <ComposerTools insert={insertEmoji} choose={() => picker.current?.click()} />
      <input ref={picker} type="file" hidden multiple aria-label="选择附件" onChange={event => {
        const files = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (files.length) add(files)
      }} />
      {attachments.length > 0 && (
        <ul className="attachments" aria-label="附件预览">
          {attachments.map(({ id, file }) => (
            <li key={id} title={file.name + ' · ' + fileSize(file.size)}>
              <FilePreview file={file} />
              <button aria-label={'移除附件 ' + file.name} onClick={() => remove(id)}><X size={14} /></button>
            </li>
          ))}
        </ul>
      )}
      <textarea ref={input} aria-label="消息草稿" rows={2} value={text}
        onChange={event => { setError(''); edit({ ...draft, text: event.target.value }) }}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return
          event.preventDefault()
          if (!event.repeat) submit()
        }} />
      {error && <div className="sync" role="alert">{error}</div>}
      <div className="send">
        {attachments.length ? <span role="status">附件仅供预览，移除后可发送文字</span>
          : !online ? <span role="status">正在重连，草稿已保留</span>
          : problem ? <span role="alert">{problem}</span>
          : <span>{send ? 'Enter 发送，Shift + Enter 换行' : '当前仅可编辑草稿'}</span>}
        <button disabled={!canSend} onClick={submit} aria-label="发送消息">发送</button>
      </div>
    </div>
  )
}
