import { UploadTask } from './uploads'

export interface FileInfo {
  id: string
  name: string
  size: number
}

export interface Draft {
  sending?: boolean
  text: string
  attachments: readonly UploadTask[]
}

export const emptyDraft: Draft = { text: '', attachments: [] }

export const maxBytes = 100 * 1024 * 1024

export function validName(name: string) {
  return !!name && name !== '.' && name !== '..' && !/[\x00-\x1f\x7f/\\\uD800-\uDFFF]/u.test(name) &&
    new TextEncoder().encode(name).length <= 255
}

export function validFile({ id, name, size }: FileInfo) {
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) && validName(name) &&
    Number.isSafeInteger(size) && size >= 1 && size <= maxBytes
}

export function fileContent(file: FileInfo) {
  return JSON.stringify({ file_id: file.id, file_name: file.name, file_size: file.size, msg_type: 'file' })
}

// 仅解析服务端已标记的文件消息，粘贴的 JSON 或未知旧记录仍按文字展示。
export function messageFile(text: string, id: unknown): FileInfo | undefined {
  if (typeof id !== 'string') return
  try {
    const data = JSON.parse(text)
    if (data?.msg_type !== 'file' || data.file_id !== id || Object.keys(data).length !== 4 ||
        typeof data.file_name !== 'string') return
    const file = { id, name: data.file_name, size: data.file_size }
    if (validFile(file)) return file
  } catch {
    return
  }
}

export function fileSize(bytes: number) {
  if (bytes < 1024) return bytes.toFixed(2) + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(2) + ' KB'
  return (bytes / (1024 * 1024)).toFixed(2) + ' MB'
}

// 不读取拖放中的文本或 URL。浏览器把目录也列为文件时，先排除目录。
export function droppedFiles(data: DataTransfer): (File | null)[] {
  const items = Array.from(data.items ?? []).filter(item => item.kind === 'file')
  if (!items.length) return Array.from(data.files)
  return items.map(item => item.webkitGetAsEntry?.()?.isDirectory ? null : item.getAsFile())
}

export function appendFiles(previous: readonly UploadTask[], files: readonly (File | null)[]) {
  const attachments = [...previous]
  const problems = new Set<string>()
  for (const file of files) {
    if (!file?.name) problems.add('只能添加本地文件')
    else if (file.size === 0) problems.add('不能添加空文件')
    else if (file.size > maxBytes) problems.add('单个文件不能超过 100 MiB')
    else if (!validName(file.name)) problems.add('文件名无效或过长')
    else attachments.push(new UploadTask(file))
  }
  return { attachments, error: [...problems].join('，') }
}
