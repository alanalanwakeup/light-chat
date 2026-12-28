import { afterEach, describe, expect, it, vi } from 'vitest'
import { Downloads, suggestedName } from './downloads'

const file = { id: '11111111-2222-4333-8444-555555555555', name: '记录.bin', size: 1 }
const reply = { error: 0, file_id: file.id, offset: 0, file_size: 1, complete: true, data: 'AA==' }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('另存为', () => {
  it('剔除路径、控制符、双向覆盖符和系统保留名', () => {
    expect(suggestedName('记录:1?.bin')).toBe('记录_1_.bin')
    expect(suggestedName('a/b\\x\u202e.txt. ')).toBe('a_b_x_.txt')
    expect(suggestedName('..')).toBe('download.bin')
    expect(suggestedName('con.txt')).toBe('_con.txt')
  })

  it.each(['choose', 'create', 'write', 'close'])('在 %s 失败时重新选择目标并从头取块', async stage => {
    const fail = async (step: string) => { if (step === stage) throw new Error() }
    const writer = { write: () => fail('write'), close: () => fail('close'), abort: vi.fn(async () => {}) }
    const picker = vi.fn(async () => {
      await fail('choose')
      return { createWritable: async () => { await fail('create'); return writer } }
    })
    vi.stubGlobal('showSaveFilePicker', picker)
    const read = vi.fn(async () => reply)
    const task = new Downloads(read).task(7, 41, file)
    await task.start()
    expect(task.current()).toEqual({ state: 'saveError', offset: 0 })
    const opened = stage === 'write' || stage === 'close'
    expect(writer.abort).toHaveBeenCalledTimes(opened ? 1 : 0)
    stage = ''
    await task.start()
    expect(picker).toHaveBeenCalledTimes(2)
    expect(task.current().state).toBe('saved')
    expect(read).toHaveBeenCalledTimes(opened ? 2 : 1)
  })

  it('选择期间不重复启动，联系人被移除后忽略迟到的选择结果', async () => {
    const createWritable = vi.fn()
    const picker = vi.fn(async () => ({ createWritable }))
    vi.stubGlobal('showSaveFilePicker', picker)
    const read = vi.fn()
    const downloads = new Downloads(read)
    const task = downloads.task(7, 41, file)
    const first = task.start()
    const second = task.start()
    downloads.retain([{ id: 8 }])
    await Promise.all([first, second])
    expect(picker).toHaveBeenCalledOnce()
    expect(createWritable).not.toHaveBeenCalled()
    expect(read).not.toHaveBeenCalled()
    expect(downloads.task(7, 41, file)).not.toBe(task)
  })

  it('网络失败可取消未完成的保存，取消后再下载重新选文件', async () => {
    const abort = vi.fn(async () => {})
    const picker = vi.fn(async () => ({ createWritable: async () => ({ abort }) }))
    vi.stubGlobal('showSaveFilePicker', picker)
    const task = new Downloads(vi.fn().mockRejectedValue(new Error())).task(7, 41, file)
    await task.start()
    task.reset()
    expect(task.current()).toEqual({ state: 'ready', offset: 0 })
    expect(abort).toHaveBeenCalledOnce()
    await task.start()
    expect(picker).toHaveBeenCalledTimes(2)
    task.discard()
  })

  it('暂停时丢弃旧请求的迟到应答，立即继续沿用保存位置和上次写入的偏移', async () => {
    const writer = { write: vi.fn(), close: vi.fn(), abort: vi.fn(async () => {}) }
    const picker = vi.fn(async () => ({ createWritable: async () => writer }))
    vi.stubGlobal('showSaveFilePicker', picker)
    const data = btoa('x'.repeat(16384))
    const first = { ...reply, file_size: 16387, complete: false, data }
    const last = { ...reply, file_size: 16387, offset: 16384, data: 'AP9B' }
    let deliver!: (value: typeof last) => void
    const delayed = new Promise<typeof last>(resolve => { deliver = resolve })
    const read = vi.fn().mockResolvedValueOnce(first).mockReturnValueOnce(delayed).mockResolvedValueOnce(last)
    const task = new Downloads(read).task(7, 41, { ...file, size: 16387 })
    const pending = task.start()
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
    task.pause()
    task.pause()
    expect(read.mock.calls[1][2].aborted).toBe(true)
    expect(task.current()).toEqual({ state: 'paused', offset: 16384 })
    await Promise.all([task.start(), task.start()])
    expect(read.mock.calls.map(([path]) => path.split('offset=')[1])).toEqual(['0', '16384', '16384'])
    deliver(last)
    await pending
    expect(writer.write).toHaveBeenCalledTimes(2)
    expect(writer.write).toHaveBeenLastCalledWith(Uint8Array.of(0, 255, 65))
    expect(writer.close).toHaveBeenCalledOnce()
    expect(picker).toHaveBeenCalledOnce()
    expect(task.current()).toEqual({ state: 'saved', offset: 16387 })
  })

  it.each([false, true])('等待正在写入的块再暂停，最后一块为 %s', async final => {
    let finish!: () => void
    const writing = new Promise<void>(resolve => { finish = resolve })
    const writer = { write: vi.fn().mockReturnValueOnce(writing), close: vi.fn() }
    vi.stubGlobal('showSaveFilePicker', async () => ({ createWritable: async () => writer }))
    const size = final ? 1 : 16385
    const read = vi.fn().mockResolvedValueOnce(final ? reply :
      { ...reply, file_size: size, complete: false, data: btoa('x'.repeat(16384)) })
      .mockResolvedValueOnce({ ...reply, file_size: size, offset: 16384 })
    const task = new Downloads(read).task(7, 41, { ...file, size })
    const pending = task.start()
    await vi.waitFor(() => expect(writer.write).toHaveBeenCalledOnce())
    task.pause()
    expect(task.current().state).toBe('pausing')
    await task.start()
    finish()
    await pending
    expect(task.current()).toEqual({ state: 'paused', offset: final ? 1 : 16384 })
    expect(read).toHaveBeenCalledOnce()
    expect(writer.close).not.toHaveBeenCalled()
    await task.start()
    expect(task.current().state).toBe('saved')
    expect(writer.write).toHaveBeenCalledTimes(final ? 1 : 2)
    expect(read).toHaveBeenCalledTimes(final ? 1 : 2)
    expect(writer.close).toHaveBeenCalledOnce()
  })

  it('暂停后取消或删除会话释放原文件，另一条消息可以独立完成', async () => {
    const writer = { abort: vi.fn(async () => {}), write: vi.fn(), close: vi.fn() }
    const picker = vi.fn(async () => ({ createWritable: async () => writer }))
    vi.stubGlobal('showSaveFilePicker', picker)
    const read = vi.fn(async (_: string, id: number, signal: AbortSignal) => {
      if (id === 42) return reply
      return new Promise<typeof reply>((_, reject) => signal.addEventListener('abort', () => reject(new Error())))
    })
    const downloads = new Downloads(read)
    const task = downloads.task(7, 41, file)
    for (const stop of ['取消', '移除']) {
      const pending = task.start()
      await vi.waitFor(() => expect(task.current().state).toBe('loading'))
      task.pause()
      await pending
      if (stop === '取消') task.reset()
      else downloads.retain([{ id: 8 }])
    }
    await task.start()
    expect(writer.abort).toHaveBeenCalledTimes(2)
    expect(picker).toHaveBeenCalledTimes(2)
    await downloads.task(8, 42, file).start()
    expect(writer.write).toHaveBeenCalledOnce()
    expect(writer.close).toHaveBeenCalledOnce()
  })

  it('无选择器时保留暂停前的分块，只交付一次完整 Blob 并在稍后释放地址', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('showSaveFilePicker', undefined)
    const create = vi.fn().mockReturnValue('blob:download')
    const revoke = vi.fn()
    vi.stubGlobal('URL', class extends URL {
      static createObjectURL = create
      static revokeObjectURL = revoke
    })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const size = 16387
    const first = { ...reply, file_size: size, complete: false, data: btoa('x'.repeat(16384)) }
    const last = { ...reply, file_size: size, offset: 16384, data: 'AP9B' }
    const read = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce(first)
      .mockImplementationOnce((_, __, signal) => new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(new Error()))))
      .mockResolvedValueOnce(last)
    const task = new Downloads(read).task(7, 41, { ...file, size })
    await task.start()
    expect(create).not.toHaveBeenCalled()
    const pending = task.start()
    await vi.advanceTimersByTimeAsync(0)
    task.pause()
    await pending
    expect(task.current()).toEqual({ state: 'paused', offset: 16384 })
    expect(create).not.toHaveBeenCalled()
    await task.start()
    expect(read.mock.calls.map(([path]) => path.split('offset=')[1])).toEqual(['0', '0', '16384', '16384'])
    expect(create).toHaveBeenCalledOnce()
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ size, type: 'application/octet-stream' }))
    expect(click.mock.instances[0]).toMatchObject({ download: file.name, href: 'blob:download' })
    expect(task.current().state).toBe('submitted')
    await vi.runAllTimersAsync()
    expect(revoke).toHaveBeenCalledWith('blob:download')
  })
})
