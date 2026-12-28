import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { UploadFile } from './uploads'
import { Composer } from './Composer'
import { appendFiles, emptyDraft, fileSize } from './attachments'

function file(name: string, size = 1) {
  const data = new File(['x'], name)
  Object.defineProperty(data, 'size', { value: size })
  return data
}

function setup(upload?: UploadFile) {
  const send = vi.fn().mockReturnValue(true)
  const create = vi.fn().mockReturnValueOnce('blob:one').mockReturnValueOnce('blob:two')
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = create
    static revokeObjectURL = revoke
  })
  function Chat() {
    const [draft, edit] = useState(emptyDraft)
    return <Composer draft={draft} edit={edit} send={send} upload={upload} online active />
  }
  const view = render(<Chat />)
  const input = screen.getByLabelText('消息草稿') as HTMLTextAreaElement
  const picker = screen.getByLabelText('选择附件') as HTMLInputElement
  return { ...view, input, picker, send, create, revoke, user: userEvent.setup() }
}

afterEach(() => vi.unstubAllGlobals())

describe('上传附件', () => {
  it('离线或关系失效时不开始上传，失败后保留原任务，手动上传成功后可发送', async () => {
    const user = userEvent.setup()
    const draft = { text: '草稿', attachments: appendFiles([], [file('甲.txt')]).attachments }
    const send = vi.fn()
    const upload = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue(undefined)
    const ui = (online: boolean, active: boolean) =>
      <Composer draft={draft} edit={vi.fn()} send={send} upload={upload} online={online} active={active} />
    const view = render(ui(false, true))
    const button = screen.getByRole('button', { name: '上传 甲.txt' })
    expect(button).toBeDisabled()
    view.rerender(ui(true, false))
    expect(button).toBeDisabled()
    expect(upload).not.toHaveBeenCalled()
    view.rerender(ui(true, true))
    await user.click(button)
    expect(screen.getByRole('alert')).toHaveTextContent('上传失败')
    await user.click(screen.getByRole('button', { name: '重试上传 甲.txt' }))
    expect(screen.getByText('已上传，未发送')).toBeVisible()
    expect(upload.mock.calls.map(([id]) => id)).toEqual([draft.attachments[0].id, draft.attachments[0].id])
    expect(screen.getByRole('button', { name: '发送消息' })).toBeEnabled()
    expect(send).not.toHaveBeenCalled()
  })

  it('暂停一个附件不影响另一个，继续前点击发送或按回车不会恢复上传', async () => {
    const upload = vi.fn<UploadFile>().mockImplementationOnce(async (_, __, signal, progress) => {
      progress(1)
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve()))
    }).mockResolvedValue(undefined)
    const { user, input, picker, send } = setup(upload)
    const button = (name: string) => screen.getByRole('button', { name })
    await user.upload(picker, [file('甲.txt', 2), file('乙.txt')])
    await user.click(button('上传 甲.txt'))
    await user.click(button('暂停上传 甲.txt'))
    expect(upload.mock.calls[0][2].aborted).toBe(true)
    expect(screen.getByRole('progressbar')).toHaveValue(1)
    await user.click(button('上传 乙.txt'))
    expect(screen.getByText('已上传，未发送')).toBeVisible()
    expect(button('发送消息')).toBeDisabled()
    await user.type(input, '先看{Enter}')
    expect(upload).toHaveBeenCalledTimes(2)
    await user.click(button('继续上传 甲.txt'))
    expect(upload.mock.calls[2][0]).toBe(upload.mock.calls[0][0])
    expect(screen.getAllByText('已上传，未发送')).toHaveLength(2)
    expect(send).not.toHaveBeenCalled()
    await user.click(button('发送消息'))
    expect(send).toHaveBeenCalledOnce()
    expect(upload).toHaveBeenCalledTimes(3)
  })

  it('部分上传失败不发文字或文件，重试仅补传失败项，成功后清空草稿', async () => {
    const upload = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error())
      .mockResolvedValueOnce(undefined)
    const { input, picker, user, send } = setup(upload)
    await user.type(input, '先看')
    await user.upload(picker, [file('甲.txt'), file('乙.txt')])
    await user.click(screen.getByRole('button', { name: '发送消息' }))
    expect(screen.getByRole('alert')).toHaveTextContent('上传失败')
    expect(input).toHaveValue('先看')
    expect(send).not.toHaveBeenCalled()
    await user.click(input)
    await user.keyboard('{Enter}')
    expect(upload.mock.calls.map(([, file]) => file.name)).toEqual(['甲.txt', '乙.txt', '乙.txt'])
    expect(send).toHaveBeenCalledWith('先看', [
      { id: upload.mock.calls[0][0], name: '甲.txt', size: 1 },
      { id: upload.mock.calls[1][0], name: '乙.txt', size: 1 },
    ])
    expect(input).toHaveValue('')
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
  })

  it('重复暂停、继续和迟到的错误不结束当前上传，丢弃暂停任务时释放等待者', async () => {
    const item = appendFiles([], [file('甲.txt')]).attachments[0]
    let fail!: () => void
    const upload = vi.fn<UploadFile>()
      .mockReturnValueOnce(new Promise((_, reject) => { fail = () => reject(new Error()) }))
      .mockImplementation(async (_, __, signal) => new Promise<void>(resolve =>
        signal.addEventListener('abort', () => resolve())))
    const pending = item.start(upload)
    item.pause()
    item.pause()
    expect(item.start(upload)).toBe(pending)
    expect(upload).toHaveBeenCalledOnce()
    item.resume(upload)
    item.resume(upload)
    fail()
    await Promise.resolve()
    expect(item.current().state).toBe('uploading')
    expect(upload.mock.calls[1][2].aborted).toBe(false)
    item.pause()
    expect(upload.mock.calls[1][2].aborted).toBe(true)
    item.discard()
    await pending
    item.resume(upload)
    expect(upload).toHaveBeenCalledTimes(2)
  })

  it('自动上传暂停后继续失败，解除发送等待并保留原草稿供重试', async () => {
    const upload = vi.fn<UploadFile>().mockImplementationOnce(async (_, __, signal) => {
      await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(new Error())))
    }).mockRejectedValueOnce(new Error()).mockResolvedValue(undefined)
    const { input, picker, user, send } = setup(upload)
    const button = (name: string) => screen.getByRole('button', { name })
    await user.type(input, '保留')
    await user.upload(picker, file('甲.txt'))
    await user.click(button('发送消息'))
    await user.click(button('暂停上传 甲.txt'))
    await user.click(button('继续上传 甲.txt'))
    expect(send).not.toHaveBeenCalled()
    expect(input).toHaveValue('保留')
    expect(input.readOnly).toBe(false)
    expect(screen.getByRole('alert')).toHaveTextContent('上传失败')
    await user.click(button('发送消息'))
    expect(send).toHaveBeenCalledOnce()
    expect(new Set(upload.mock.calls.map(([id]) => id)).size).toBe(1)
  })

  it('同一任务进行中或完成后不重复上传', async () => {
    const item = appendFiles([], [file('记录.txt')]).attachments[0]
    let finish!: () => void
    const upload = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    const first = item.start(upload)
    expect(item.start(upload)).toBe(first)
    expect(upload).toHaveBeenCalledOnce()
    finish()
    await first
    await item.start(upload)
    expect(upload).toHaveBeenCalledOnce()
    expect(item.current()).toEqual({ state: 'complete', offset: 1 })
  })
})

describe('选择和拖入附件', () => {
  it.each(['图.PNG', '文件.txt'])('按字节检查 %s 的空文件和上下界，保留合规项与顺序', name => {
    const max = 100 * 1024 * 1024
    const files = [file(name, 0), file(name), file(name, max), file(name, max + 1)]
    const result = appendFiles([], files)
    expect(result.attachments.map(item => item.file.size)).toEqual([1, max])
    expect(result.error).toBe('不能添加空文件，单个文件不能超过 100 MiB')
    expect(files.map(item => fileSize(item.size))).toEqual(['0.00 B', '1.00 B', '100.00 MB', '100.00 MB'])
  })

  it('文件名按 UTF-8 校验，拒绝目录分隔符、控制字符和超过 255 字节的名称', () => {
    const valid = '甲'.repeat(85)
    const files = [valid, valid + 'x', '.', '..', 'a/b', 'a\\b', 'a\nb'].map(name => file(name))
    const result = appendFiles([], files)
    expect(result.attachments.map(item => item.file.name)).toEqual([valid])
    expect(result.error).toBe('文件名无效或过长')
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
