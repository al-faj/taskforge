import { isMobileViewport, isNativeBackdrop, canDismissMobile } from '../lib/mobile-dismiss'
import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
} from 'react'
import { Avatar } from './Avatar'
import { invalidateAvatar } from '../lib/avatar-store'
import {
  removeAvatar,
  uploadAvatar,
  validateAvatarSource,
} from '../lib/avatar-api'
import { avatarCrop } from '../lib/avatar-crop'
import { compressAvatar } from '../lib/avatar-compression'
import { prepareAvatarSource } from '../lib/avatar-source'
import { getSessionVersion } from '../lib/auth-tokens'
import './ProfilePhoto.css'

type Props = {
  userId: string
  name: string
  disabled: boolean
  onBusyChange: (busy: boolean) => void
}

export function ProfilePhoto({
  userId,
  name,
  disabled,
  onBusyChange,
}: Props) {
  const fileInput = useRef<HTMLInputElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)

  const drag = useRef<{
    pointerId: number
    x: number
    y: number
    horizontal: number
    vertical: number
  } | null>(null)
  const lock = useRef(false)
  const decodeLock = useRef(false)
  const [decoding, setDecoding] = useState(false)
  const selection = useRef(0)
  const mounted = useRef(true)
  const currentBitmap = useRef<ImageBitmap | null>(null)

  const [bitmap, setBitmap] = useState<ImageBitmap | null>(null)
  const [zoom, setZoom] = useState(1)
  const [horizontal, setHorizontal] = useState(50)
  const [vertical, setVertical] = useState(50)
  const [busy, setBusy] = useState(false)

  const [notice, setNotice] = useState<{
    message: string
    error: boolean
  } | null>(null)

  useEffect(() => {
    mounted.current = true

    return () => {
      mounted.current = false
      selection.current += 1
      currentBitmap.current?.close()
      currentBitmap.current = null
    }
  }, [])

  useEffect(() => {
    if (!bitmap) return

    const modal = dialog.current

    if (!modal) return

    if (!modal.open) modal.showModal()
    if (isMobileViewport()) canvas.current?.focus({ preventScroll: true })

    return () => {
      if (modal.open) modal.close()
    }
  }, [bitmap])

  function startDrag(event: PointerEvent<HTMLCanvasElement>) {
    if (!bitmap || busy || disabled || event.button !== 0) return
    if (!event.isPrimary) return

    event.currentTarget.setPointerCapture(event.pointerId)

    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      horizontal,
      vertical,
    }
  }

  function movePhoto(event: PointerEvent<HTMLCanvasElement>) {
    const start = drag.current

    if (
      !bitmap ||
      !start ||
      start.pointerId !== event.pointerId ||
      busy ||
      disabled
    ) return

    const bounds = event.currentTarget.getBoundingClientRect()
    if (bounds.width <= 0) return

    const side = Math.min(bitmap.width, bitmap.height) / zoom
    const scale = side / bounds.width

    const availableX = bitmap.width - side
    const availableY = bitmap.height - side

    const clamp = (value: number) =>
      Math.max(0, Math.min(100, value))

    if (availableX > 0) {
      setHorizontal(clamp(
        start.horizontal -
        (event.clientX - start.x) * scale / availableX * 100
      ))
    }

    if (availableY > 0) {
      setVertical(clamp(
        start.vertical -
        (event.clientY - start.y) * scale / availableY * 100
      ))
    }
  }

  function discardCrop() {
    drag.current = null
    selection.current += 1
    currentBitmap.current?.close()
    currentBitmap.current = null
    setBitmap(null)
    setZoom(1)
    setHorizontal(50)
    setVertical(50)
  }

  async function chooseFile(file: File) {
    if (disabled || lock.current || decodeLock.current) return

    discardCrop()
    setNotice(null)

    const error = validateAvatarSource(file)

    if (error) {
      setNotice({ message: error, error: true })
      return
    }

    const attempt = selection.current
    const version = getSessionVersion()

    decodeLock.current = true
    setDecoding(true)

    try {
      const decoded = await prepareAvatarSource(file)

      if (
        !mounted.current ||
        selection.current !== attempt ||
        version !== getSessionVersion()
      ) {
        decoded.close()
        return
      }

      currentBitmap.current = decoded
      setBitmap(decoded)
    } catch (error) {
      if (
        mounted.current &&
        selection.current === attempt &&
        version === getSessionVersion()
      ) {
        setNotice({
          message: error instanceof Error
            ? error.message
            : 'Unable to open the selected image.',
          error: true,
        })
      }
    } finally {
      decodeLock.current = false

      if (mounted.current) {
        setDecoding(false)
      }
    }
  }

  useEffect(() => {
    if (!bitmap || !canvas.current) return

    const context = canvas.current.getContext('2d')
    if (!context) return

    const crop = avatarCrop(
      bitmap.width,
      bitmap.height,
      zoom,
      horizontal,
      vertical,
    )

    context.clearRect(0, 0, 256, 256)

    context.drawImage(
      bitmap,
      crop.x,
      crop.y,
      crop.side,
      crop.side,
      0,
      0,
      256,
      256,
    )
  }, [bitmap, zoom, horizontal, vertical])

  async function execute(
    action: () => Promise<unknown>,
    message: string,
  ) {
    if (disabled || lock.current || decodeLock.current) return

    const version = getSessionVersion()

    lock.current = true
    setBusy(true)
    onBusyChange(true)
    setNotice(null)

    try {
      await action()

      if (version !== getSessionVersion()) return

      invalidateAvatar(userId, version)

      if (!mounted.current) return

      discardCrop()
      setNotice({ message, error: false })
    } catch (error) {
      if (
        mounted.current &&
        version === getSessionVersion()
      ) {
        setNotice({
          message: error instanceof Error
            ? error.message
            : 'Unable to update your profile photo.',
          error: true,
        })
      }
    } finally {
      lock.current = false

      if (mounted.current) {
        setBusy(false)
        onBusyChange(false)
      }
    }
  }

  function savePhoto() {
    const preview = canvas.current

    if (!preview || !bitmap) return

    void execute(async () => {
      const version = getSessionVersion()

      const image = await compressAvatar(preview)

      if (version !== getSessionVersion()) {
        throw new Error('Your session has changed.')
      }

      await uploadAvatar(image)
    }, 'Profile photo updated.')
  }

  return (
    <div className="tf-profile-photo">
      <div className="tf-profile-photo-row">
        <button
          type="button"
          className="tf-avatar-camera-button"
          aria-label="Change profile picture"
          title="Change profile picture"
          disabled={disabled || busy || decoding}
          onClick={() => fileInput.current?.click()}
        >
          <Avatar
            userId={userId}
            name={name}
            className="settings-avatar tf-profile-photo-avatar"
          />

          <span className="tf-avatar-camera" aria-hidden="true">
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 7h4l2-3h4l2 3h4v13H4z" />
              <circle cx="12" cy="13" r="4" />
            </svg>
          </span>
        </button>

        <div className="tf-profile-photo-controls">
          <strong>Profile photo</strong>
          <p>JPEG, PNG or WebP. Up to 25 MB.</p>
          {decoding && (
            <p role="status">Preparing your photo…</p>
          )}
          <p>Your photo is automatically resized and compressed.</p>

          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            aria-label="Choose profile photo"
            hidden
            disabled={disabled || busy || decoding}
            onChange={event => {
              const file = event.target.files?.[0]
              event.target.value = ''

              if (file) void chooseFile(file)
            }}
          />

          <div className="tf-profile-photo-actions">
            <button
              type="button"
              disabled={disabled || busy || decoding}
              onClick={() => fileInput.current?.click()}
            >
              Change photo
            </button>

            <button
              type="button"
              disabled={disabled || busy || decoding}
              onClick={() => {
                if (window.confirm('Remove your profile photo?')) {
                  void execute(removeAvatar, 'Profile photo removed.')
                }
              }}
            >
              Remove photo
            </button>
          </div>
        </div>
      </div>

      {bitmap && (
        <dialog
          ref={dialog}
          className="tf-photo-dialog" data-tf-mobile-native="true"
          onPointerDown={event => {
            if (isMobileViewport() && !busy && !lock.current && isNativeBackdrop(event) && canDismissMobile(true)) discardCrop()
          }}
          aria-labelledby="tf-photo-editor-title"
          onCancel={event => {
            event.preventDefault()
            if (!busy) discardCrop()
          }}
        >
          <div className="tf-photo-dialog-inner">

            <header className="tf-photo-dialog-header">
              <div>
                <h3 id="tf-photo-editor-title">
                  Edit profile photo
                </h3>
                <p>Adjust your photo before saving.</p>
              </div>

              <button
                type="button"
                data-tf-mobile-close-icon="true" className="tf-photo-close"
                aria-label="Close photo editor"
                disabled={busy}
                onClick={discardCrop}
              >
                ×
              </button>
            </header>

            <div className="tf-photo-editor-stage">
              <canvas
                ref={canvas}
                width={256}
                height={256}
                tabIndex={0}
                className="tf-photo-crop-preview"
                aria-label="Circular photo preview. Use arrow keys to reposition."
                onPointerDown={startDrag}
                onPointerMove={movePhoto}
                onPointerUp={() => { drag.current = null }}
                onPointerCancel={() => { drag.current = null }}
                onLostPointerCapture={() => { drag.current = null }}
                onKeyDown={event => {
                  if (busy || disabled) return

                  if (event.key === 'ArrowLeft') {
                    event.preventDefault()
                    setHorizontal(value => Math.min(100, value + 5))
                  } else if (event.key === 'ArrowRight') {
                    event.preventDefault()
                    setHorizontal(value => Math.max(0, value - 5))
                  } else if (event.key === 'ArrowUp') {
                    event.preventDefault()
                    setVertical(value => Math.min(100, value + 5))
                  } else if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    setVertical(value => Math.max(0, value - 5))
                  }
                }}
              />

              <p>Drag to reposition · Zoom to adjust</p>
            </div>

            <div className="tf-photo-zoom-row">

              <span aria-hidden="true">−</span>

              <input
                type="range"
                aria-label="Photo zoom"
                min={1}
                max={3}
                step={0.05}
                value={zoom}
                disabled={disabled || busy || decoding}
                onChange={event => setZoom(Number(event.target.value))}
              />

              <span aria-hidden="true">+</span>

              <button
                type="button"
                disabled={disabled || busy || decoding}
                onClick={() => {
                  setZoom(1)
                  setHorizontal(50)
                  setVertical(50)
                }}
              >
                Reset
              </button>

            </div>

            {notice && (
              <p
                className={`settings-notice ${notice.error ? 'is-error' : 'is-success'}`}
                role={notice.error ? 'alert' : 'status'}
              >
                {notice.message}
              </p>
            )}

            <footer className="tf-photo-dialog-footer">

              <button
                type="button"
                disabled={disabled || busy || decoding}
                onClick={discardCrop}
              >
                Cancel
              </button>

              <button
                type="button"
                className="tf-photo-save"
                disabled={disabled || busy || decoding}
                onClick={savePhoto}
              >
                {busy ? 'Saving…' : 'Save photo'}
              </button>

            </footer>
          </div>
        </dialog>
      )}

      {!bitmap && notice && (
        <p
          className={`settings-notice ${notice.error ? 'is-error' : 'is-success'}`}
          role={notice.error ? 'alert' : 'status'}
        >
          {notice.message}
        </p>
      )}
    </div>
  )
}
