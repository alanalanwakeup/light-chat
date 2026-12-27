export interface Attachment {
  id: number
  file: File
}

export interface Draft {
  text: string
  attachments: readonly Attachment[]
}

export const emptyDraft: Draft = { text: '', attachments: [] }

const maxBytes = 100 * 1024 * 1024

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

export function appendFiles(previous: readonly Attachment[], files: readonly (File | null)[]) {
  const attachments = [...previous]
  let id = previous.at(-1)?.id ?? 0
  const problems = new Set<string>()
  for (const file of files) {
    if (!file?.name) problems.add('只能添加本地文件')
    else if (file.size === 0) problems.add('不能添加空文件')
    else if (file.size > maxBytes) problems.add('单个文件不能超过 100 MiB')
    else attachments.push({ id: ++id, file })
  }
  return { attachments, error: [...problems].join('，') }
}
