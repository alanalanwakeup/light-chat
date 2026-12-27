import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AvatarEditor } from './AvatarEditor'
import { AvatarAuthorizationError, type Session } from './client'

const png = 'data:image/png;base64,iVBORw0KGgo='
const url = 'media://avatar/avatar_' + 'b'.repeat(32)
const button = (name: string) => screen.getByRole('button', { name })

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function setup(width = 1200, height = 800) {
  const close = vi.fn()
  const draw = vi.fn()
  vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width, height, close }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: draw } as unknown as CanvasRenderingContext2D)
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(png)
  const uploadAvatar = vi.fn().mockResolvedValue(url)
  const updateProfile = vi.fn().mockResolvedValue(undefined)
  const session: Session = {
    account: { id: 7, name: '七号' }, contacts: [], closed: new AbortController().signal,
    conversations: async () => [], close: vi.fn(), uploadAvatar, updateProfile,
  }
  const back = vi.fn()
  const view = render(<AvatarEditor session={session} online back={back} />)
  const source = { size: 123, name: 'sample.jpg', slice: () => ({
    arrayBuffer: async () => new Uint8Array([255, 216, 255]).buffer,
  }) }
  fireEvent.change(screen.getByLabelText('选择图片'), { target: { files: [source] } })
  return { ...view, user: userEvent.setup(), close, encode, draw, back, uploadAvatar, updateProfile }
}

describe('头像窗口', () => {
  it('取消选区不上传，卸载释放位图', async () => {
    const { user, back, close, unmount, uploadAvatar } = setup()
    await screen.findByRole('dialog', { name: '裁剪头像' })
    await user.click(button('取消'))
    expect(back).toHaveBeenCalledOnce()
    expect(uploadAvatar).not.toHaveBeenCalled()
    unmount()
    expect(close).toHaveBeenCalledOnce()
  })

  it.each([[8193, 1], [5000, 5000]])('超出像素限制时不上传，立即释放 %i × %i 位图', async (w, h) => {
    const { close, uploadAvatar } = setup(w, h)
    expect(await screen.findByRole('alert')).toHaveTextContent('8192')
    expect(close).toHaveBeenCalledOnce()
    expect(uploadAvatar).not.toHaveBeenCalled()
  })

  it('裁剪编码失败可重试，大图按比例缩小，上传失败不发资料请求', async () => {
    const { user, draw, encode, uploadAvatar, updateProfile, back } = setup()
    encode.mockReturnValueOnce('data:,')
    uploadAvatar.mockRejectedValueOnce(new Error())
    await user.click(await screen.findByRole('button', { name: '确定' }))
    expect(screen.getByRole('alert')).toHaveTextContent('头像编码失败')
    expect(uploadAvatar).not.toHaveBeenCalled()
    await user.click(button('确定'))
    expect(draw).toHaveBeenLastCalledWith(expect.anything(), 300, 100, 600, 600, 0, 0, 512, 512)
    expect(screen.getByRole('alert')).toHaveTextContent('头像上传失败')
    expect(updateProfile).not.toHaveBeenCalled()
    await user.click(button('重试'))
    expect(uploadAvatar).toHaveBeenCalledTimes(2)
    expect(uploadAvatar).toHaveBeenLastCalledWith(png)
    expect(updateProfile).toHaveBeenCalledWith({ avatar: { url, png } })
    expect(back).toHaveBeenCalledOnce()
  })

  it('上传授权失效后可直接重传裁剪结果', async () => {
    const { user, updateProfile, uploadAvatar, back } = setup()
    updateProfile.mockRejectedValueOnce(new AvatarAuthorizationError())
    await user.click(await screen.findByRole('button', { name: '确定' }))
    expect(screen.getByRole('alert')).toHaveTextContent('请重试上传')
    await user.click(button('重试'))
    expect(uploadAvatar).toHaveBeenCalledTimes(2)
    expect(back).toHaveBeenCalledOnce()
  })

  it('保存失败复用已上传的地址，不重复上传', async () => {
    const { user, updateProfile, uploadAvatar, back } = setup()
    updateProfile.mockRejectedValueOnce(new Error())
    await user.click(await screen.findByRole('button', { name: '确定' }))
    expect(screen.getByRole('alert')).toHaveTextContent('资料保存失败')
    expect(back).not.toHaveBeenCalled()
    await user.click(button('重试'))
    expect(uploadAvatar).toHaveBeenCalledOnce()
    expect(updateProfile).toHaveBeenCalledTimes(2)
    expect(back).toHaveBeenCalledOnce()
  })
})
