import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Composer } from './Composer'
import { appendFiles, emptyDraft, fileSize } from './attachments'

function file(name: string, size = 1) {
  const data = new File(['x'], name)
  Object.defineProperty(data, 'size', { value: size })
  return data
}

function setup() {
  const send = vi.fn().mockReturnValue(true)
  const create = vi.fn().mockReturnValueOnce('blob:one').mockReturnValueOnce('blob:two')
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create
    static revokeObjectURL = revoke
  })
  function Chat() {
    const [draft, edit] = useState(emptyDraft)
    return <Composer draft={draft} edit={edit} send={send} online active />
  }
  const view = render(<Chat />)
  const input = screen.getByLabelText('消息草稿') as HTMLTextAreaElement
  const picker = screen.getByLabelText('选择附件') as HTMLInputElement
  return { ...view, input, picker, send, create, revoke, user: userEvent.setup() }
}

afterEach(() => vi.unstubAllGlobals())

describe('选择和拖入附件', () => {
  it.each(['图.PNG', '文件.txt'])('按字节检查 %s 的空文件和上下界，保留合规项与顺序', name => {
    const max = 100 * 1024 * 1024
    const files = [file(name, 0), file(name), file(name, max), file(name, max + 1)]
    const result = appendFiles([], files)
    expect(result.attachments.map(item => item.file.size)).toEqual([1, max])
    expect(result.error).toBe('不能添加空文件，单个文件不能超过 100 MiB')
    expect(files.map(item => fileSize(item.size))).toEqual(['0.00 B', '1.00 B', '100.00 MB', '100.00 MB'])
  })

  it('大小按 1024 进位并保留两位小数', () => {
    expect([1023, 1024, 1536, 1024 * 1024].map(fileSize)).toEqual(['1023.00 B', '1.00 KB', '1.50 KB', '1.00 MB'])
  })

  it('多选不改文字和选区，取消不会清空已选项，重复选同名文件可分别移除', async () => {
    const { user, input, picker, send } = setup()
    await user.type(input, '先看再看')
    input.setSelectionRange(1, 3)
    const note = file('笔记.txt', 1536)
    expect(picker.multiple).toBe(true)
    await user.upload(picker, [note, file('表格.csv')])
    expect(picker.value).toBe('')
    expect(input).toHaveFocus()
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 3])
    fireEvent.change(picker, { target: { files: [] } })
    await user.upload(picker, note)
    const list = screen.getByRole('list', { name: '附件预览' })
    expect(within(list).getAllByRole('listitem').map(item => item.textContent))
      .toEqual(['笔记.txt1.50 KB', '表格.csv1.00 B', '笔记.txt1.50 KB'])
    await user.click(screen.getAllByRole('button', { name: '移除附件 笔记.txt' })[0])
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    expect(input).toHaveValue('先看再看')
    expect(send).not.toHaveBeenCalled()
  })

  it('大写扩展名与 JPEG 都可预览，删除或卸载时释放各自对象地址', async () => {
    const { user, picker, create, revoke, unmount } = setup()
    await user.upload(picker, [file('湖面.PNG'), file('照片.jpeg'), file('记录.txt')])
    expect(create).toHaveBeenCalledTimes(2)
    expect(screen.getByAltText('湖面.PNG')).toHaveAttribute('src', 'blob:one')
    expect(screen.getByAltText('照片.jpeg')).toHaveAttribute('src', 'blob:two')
    await user.click(screen.getByRole('button', { name: '移除附件 湖面.PNG' }))
    expect(revoke.mock.calls).toEqual([['blob:one']])
    expect(screen.getByAltText('照片.jpeg')).toHaveAttribute('src', 'blob:two')
    unmount()
    expect(revoke.mock.calls).toEqual([['blob:one'], ['blob:two']])
  })

  it('坏图退回文件名和大小并立即释放预览地址', async () => {
    const { user, picker, revoke } = setup()
    await user.upload(picker, file('坏图.jpg', 16))
    fireEvent.error(screen.getByAltText('坏图.jpg'))
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByText('坏图.jpg')).toBeVisible()
    expect(screen.getByText('16.00 B')).toBeVisible()
    expect(revoke).toHaveBeenCalledOnce()
  })

  it('忽略文字或路径，在目录、不可读项、空文件之间仍能加入有效文件', () => {
    const { input, create } = setup()
    fireEvent.change(input, { target: { value: '原草稿' } })
    const text = { kind: 'string', getAsString: vi.fn() }
    expect(fireEvent.drop(input, { dataTransfer: { items: [text], files: [] } })).toBe(false)
    expect(text.getAsString).not.toHaveBeenCalled()
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
    const folder = { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }), getAsFile: vi.fn() }
    const item = (value: File | null) => ({ kind: 'file', getAsFile: () => value })
    fireEvent.drop(input, { dataTransfer: { items: [
      folder, item(null), item(file('空.png', 0)), item(file('a.txt')), text, item(file('b.txt')),
    ] } })
    expect(folder.getAsFile).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent('只能添加本地文件，不能添加空文件')
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(input).toHaveValue('原草稿')
    expect(create).not.toHaveBeenCalled()
  })

  it('拖放提示只响应文件，离开输入区或放下后恢复', () => {
    const { input } = setup()
    const composer = input.closest('.composer')!
    const dataTransfer = { types: ['Files'], files: [file('记录.txt')] }
    fireEvent.dragOver(input, { dataTransfer: { types: ['text/plain'] } })
    expect(composer).not.toHaveClass('dragging')
    fireEvent.dragOver(input, { dataTransfer })
    expect(composer).toHaveClass('dragging')
    fireEvent.dragLeave(input)
    expect(composer).not.toHaveClass('dragging')
    fireEvent.dragOver(input, { dataTransfer })
    fireEvent.drop(input, { dataTransfer })
    expect(composer).not.toHaveClass('dragging')
    expect(screen.getByText('记录.txt')).toBeVisible()
  })

  it('有附件时保留表情和文字，按钮和回车均不发送，移除后恢复文本发送', async () => {
    const { user, input, send } = setup()
    await user.type(input, '先看')
    fireEvent.drop(input, { dataTransfer: { files: [file('记录.txt')] } })
    await user.click(screen.getByRole('button', { name: '表情' }))
    await user.click(screen.getByRole('button', { name: '🙂' }))
    await user.keyboard('{Enter}')
    const button = screen.getByRole('button', { name: '发送消息' })
    expect(button).toBeDisabled()
    await user.click(button)
    expect(send).not.toHaveBeenCalled()
    expect(input).toHaveValue('先看🙂')
    await user.click(screen.getByRole('button', { name: '移除附件 记录.txt' }))
    expect(input).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(send.mock.calls).toEqual([['先看🙂']])
    expect(input).toHaveValue('')
  })
})
