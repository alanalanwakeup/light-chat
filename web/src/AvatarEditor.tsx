import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Avatar } from './Avatar'
import { checkFile, cropPng, initialCrop, moveCrop, supportedImage, type Crop } from './crop'
import { AvatarAuthorizationError, type Session } from './client'

type Props = { session: Session, online: boolean, back(): void }

export function AvatarEditor({ session, online, back }: Props) {
  const modal = useRef<HTMLDialogElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const [image, setImage] = useState<ImageBitmap>()
  const [crop, setCrop] = useState<Crop>()
  const [png, setPng] = useState('')
  const [url, setUrl] = useState('')
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const editing = !!image && !!crop && !png
  const title = editing ? '裁剪头像' : '头像'
  const pending = !!status

  useLayoutEffect(() => {
    const dialog = modal.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])

  useLayoutEffect(() => () => image?.close(), [image])

  async function choose(source: File) {
    const problem = checkFile(source)
    setError(problem)
    if (problem) return
    setStatus('正在读取图片…')
    try {
      const header = await source.slice(0, 12).arrayBuffer()
      if (!supportedImage(new Uint8Array(header))) throw new Error()
      const bitmap = await createImageBitmap(source)
      if (!modal.current) return bitmap.close()
      if (bitmap.width > 8192 || bitmap.height > 8192 || bitmap.width * bitmap.height > 24000000) {
        bitmap.close()
        setError('图片单边不能超过 8192 像素，总像素不能超过 2400 万')
        return
      }
      setImage(bitmap)
      setCrop(initialCrop(bitmap))
    } catch {
      setError('无法读取图片，请重新选择')
    } finally {
      setStatus('')
    }
  }

  async function confirm() {
    if (pending || !online || !session.uploadAvatar || !session.updateProfile) return
    if (!image || !crop) return file.current?.click()
    let preview = png
    let address = url
    setError('')
    try {
      if (!preview) {
        preview = cropPng(image, crop)
        setPng(preview)
      }
      if (!address) {
        setStatus('正在上传头像…')
        address = await session.uploadAvatar(preview)
        setUrl(address)
      }
      setStatus('正在保存头像…')
      await session.updateProfile({ avatar: { url: address, png: preview } })
      back()
    } catch (reason) {
      if (reason instanceof AvatarAuthorizationError) {
        setUrl('')
        setError('无法确认头像归属，请重试上传')
        return
      }
      setError(!preview ? '头像编码失败' : address ? '资料保存失败，请重试' : '头像上传失败，请重试')
    } finally {
      setStatus('')
    }
  }

  return (
    <dialog ref={modal} aria-label={title} className={'remark avatar-editor' + (editing ? ' cropping' : '')}
      onCancel={event => {
        event.preventDefault()
        if (!pending) back()
      }}>
      <form onSubmit={event => { event.preventDefault(); void confirm() }}>
        <h4>{title}</h4>
        <input ref={file} type="file" hidden aria-label="选择图片" accept=".png,.jpg,.jpeg,.bmp,.webp"
          onChange={event => {
            const source = event.target.files?.[0]
            event.target.value = ''
            if (source) void choose(source)
          }} />
        {editing ? <CropArea image={image} crop={crop} change={setCrop} /> :
          png ? <img className="avatar" src={png} alt="裁剪结果" /> : <Avatar person={session.account} />}
        {!online ? <p role="status">正在重连，请稍后重试</p> : pending ? <p role="status">{status}</p> :
          error && <p role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="submit" disabled={!online || pending || !session.uploadAvatar}>
            {png && error ? '重试' : image ? '确定' : '更换头像'}
          </button>
          <button type="button" disabled={pending} onClick={back}>取消</button>
        </div>
      </form>
    </dialog>
  )
}

type Drag = { id: number, x: number, y: number, start: Crop, corner?: string }

function CropArea({ image, crop, change }: { image: ImageBitmap, crop: Crop, change(value: Crop): void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | undefined>(undefined)
  const { width, height } = image
  const stageWidth = 600
  const stageHeight = 400
  const scale = Math.min(stageWidth / width, stageHeight / height)
  useLayoutEffect(() => {
    const view = canvas.current!
    view.getContext('2d')!.drawImage(image, 0, 0, view.width, view.height)
    frame.current?.focus()
  }, [image])

  function start(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !event.isPrimary) return
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY,
      start: crop, corner: (event.target as HTMLElement).dataset.corner }
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const point = drag.current
    if (!point || point.id !== event.pointerId) return
    const bounds = canvas.current!.getBoundingClientRect()
    change(moveCrop(image, point.start, (event.clientX - point.x) * width / bounds.width,
      (event.clientY - point.y) * height / bounds.height, point.corner))
  }

  function key(event: KeyboardEvent) {
    const step = Math.max(1, Math.round(4 / scale))
    const keys: Record<string, [number, number, string?]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
      '+': [step, step, 'se'], '=': [step, step, 'se'], '-': [-step, -step, 'se'],
    }
    const offset = keys[event.key]
    if (!offset) return
    event.preventDefault()
    change(moveCrop(image, crop, ...offset))
  }

  return (
    <>
      <div className="crop-stage">
        <div className="crop-image" style={{
          width: width * scale / stageWidth * 100 + '%', height: height * scale / stageHeight * 100 + '%',
        }}>
          <canvas ref={canvas} width={Math.max(1, Math.round(width * scale * 2))}
            height={Math.max(1, Math.round(height * scale * 2))} />
          <div className="crop-frame" role="group" aria-label="移动或缩放选区" aria-describedby="crop-help"
            tabIndex={0} ref={frame} onKeyDown={key} onPointerDown={start} onPointerMove={move}
            onLostPointerCapture={() => { drag.current = undefined }}
            style={{ left: crop.x / width * 100 + '%', top: crop.y / height * 100 + '%',
              width: crop.edge / width * 100 + '%', height: crop.edge / height * 100 + '%' }}>
            {['nw', 'ne', 'sw', 'se'].map(corner => <i key={corner} data-corner={corner} />)}
          </div>
        </div>
      </div>
      <p id="crop-help">拖动选区，拉动四角缩放。也可用方向键和 + / − 键。</p>
    </>
  )
}
