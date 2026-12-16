import { useEffect, useRef, useState } from 'react'
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
} from '@fluentui/react-components'
import { Smartphone } from 'lucide-react'
import { ChoiceDropdown } from '../../src/renderer/src/app/SharedDropdown'
import './lan-share.css'

type Share = {
  status: 'waiting' | 'pending' | 'ready' | 'denied' | 'closed'
  link?: string
  code?: string
  count: number
  size: number
  expiresAt: number
  address?: string
  playlistId?: string | null
}

export type LanAPI = {
  lanAddresses(): Promise<string[]>
  lanState(): Promise<Share>
  lanStart(address: string, playlistId: string | null): Promise<Share>
  lanStop(): Promise<Share>
  lanApprove(code: string): Promise<Share>
  lanDeny(): Promise<Share>
  onLanChanged(fn: () => void): () => void
}

const closed: Share = { status: 'closed', count: 0, size: 0, expiresAt: 0 }
type View = {
  share: Share
  busy?: 'starting' | 'changing' | 'stopping'
  expired?: boolean
  error?: string
}
const active = (share: Share) => ['waiting', 'pending', 'ready'].includes(share.status)

// Stop supersedes an in-flight start. Events during a command are reconciled afterwards.
export function createShareSession(api: LanAPI, publish: (view: View) => void) {
  let view: View = { share: closed }
  let revision = 0
  let disposed = false
  let dirty = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function update(next: View) {
    view = next
    publish(next)
  }
  function accept(share: Share) {
    clearTimeout(timer)
    if (active(share)) {
      const remaining = share.expiresAt - Date.now()
      if (remaining <= 0) return stop(true)
      timer = setTimeout(() => void stop(true), remaining)
    }
    const expired =
      share.status === 'closed' && active(view.share) && view.share.expiresAt <= Date.now()
    update({ share, expired })
  }
  async function refresh() {
    if (disposed) return
    if (view.busy) {
      dirty = true
      return
    }
    const id = ++revision
    try {
      const share = await api.lanState()
      if (id === revision) accept(share)
    } catch {
      if (id === revision) update({ share: closed, error: '无法读取共享状态，请停止后重试。' })
    }
  }
  async function run(busy: 'starting' | 'changing', operation: () => Promise<Share>) {
    if (disposed || view.busy || view.error) return
    const id = ++revision
    dirty = false
    update({ share: view.share, busy })
    try {
      const share = await operation()
      if (id === revision) accept(share)
    } catch {
      if (id === revision) {
        dirty = false
        update({
          share: closed,
          error:
            busy === 'starting'
              ? '无法开启共享，请检查网络并选择含本地歌曲的范围（最多一万首）。'
              : '配对操作未完成，请停止后重试。',
        })
      }
    }
    if (dirty && id === revision) {
      dirty = false
      await refresh()
    }
  }
  async function stop(expired = false) {
    if (disposed || view.busy === 'stopping') return
    clearTimeout(timer)
    const id = ++revision
    dirty = false
    update({ share: closed, busy: 'stopping', expired })
    try {
      await api.lanStop()
      if (id === revision) update({ share: closed, expired })
    } catch {
      if (id === revision) update({ share: closed, expired, error: '未能确认停止，请重试。' })
    }
  }
  const unsubscribe = api.onLanChanged(() => void refresh())
  void refresh()
  return {
    start(address: string, playlistId: string | null) {
      if (!active(view.share) && !view.error && address)
        return run('starting', () => api.lanStart(address, playlistId))
    },
    approve(code: string) {
      if (view.share.status !== 'pending' || code !== view.share.code || !/^\d{6}$/.test(code))
        return
      if (view.share.expiresAt <= Date.now()) return stop(true)
      return run('changing', () => api.lanApprove(code))
    },
    deny() {
      if (view.share.status === 'pending') return run('changing', () => api.lanDeny())
    },
    stop,
    dispose() {
      disposed = true
      ++revision
      clearTimeout(timer)
      unsubscribe()
      if (view.share.status !== 'closed' || view.busy === 'starting' || view.error) {
        void api.lanStop().catch(() => {})
      }
    },
  }
}

export async function pairingMatrix(link: string) {
  if (!/^fitbaymusic:\/\/pair\?v=1&host=[\d.]+&port=\d+#[a-f0-9]{64}$/.test(link)) {
    throw new Error('配对链接格式不正确')
  }
  const { QRCodeWriter, BarcodeFormat } = await import('@zxing/library')
  return new QRCodeWriter().encode(link, BarcodeFormat.QR_CODE, 0, 0, new Map())
}

function Pairing({ link }: { link: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    void pairingMatrix(link)
      .then((matrix) => {
        const node = canvas.current
        if (!live || !node) return
        const context = node.getContext('2d')
        if (!context) throw new Error()
        const size = matrix.getWidth()
        node.width = node.height = size * 4
        context.fillStyle = 'white'
        context.fillRect(0, 0, node.width, node.height)
        context.fillStyle = 'black'
        for (let y = 0; y < size; y++) {
          for (let x = 0; x < size; x++) {
            if (matrix.get(x, y)) context.fillRect(x * 4, y * 4, 4, 4)
          }
        }
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [link])
  return (
    <>
      <p>用同一网络下的手机扫码，在 FitBay Music 中打开。请勿转发配对链接。</p>
      {failed ? (
        <p>二维码生成失败，请手动配对。</p>
      ) : (
        <canvas ref={canvas} role="img" aria-label="本次同步的配对二维码" />
      )}
      <details>
        <summary>手动配对</summary>
        <p>选中并复制完整链接，在手机端粘贴。</p>
        <textarea
          aria-label="临时配对链接"
          readOnly
          value={link}
          onFocus={(e) => e.currentTarget.select()}
        />
      </details>
    </>
  )
}

type Props = { playlists: { id: string; name: string; system?: boolean }[]; current?: string }

export function LanShare({ playlists, current }: Props) {
  const [open, setOpen] = useState(false)
  const [addresses, setAddresses] = useState<string[]>()
  const [address, setAddress] = useState('')
  const [scope, setScope] = useState('')
  const [view, setView] = useState<View>({ share: closed })
  const session = useRef<ReturnType<typeof createShareSession> | null>(null)

  useEffect(() => {
    if (!open) return
    const api = window.music
    if (!api.lanAddresses || !api.onLanChanged) {
      setAddresses([])
      return
    }
    const controller = createShareSession(api, setView)
    session.current = controller
    void api
      .lanAddresses()
      .then((list) => {
        if (session.current !== controller) return
        setAddresses(list)
        setAddress(list[0] ?? '')
      })
      .catch(() => {
        if (session.current === controller) setAddresses([])
      })
    return () => {
      session.current = null
      controller.dispose()
    }
  }, [open])

  const choices = [
    { value: 'all', label: '整个本地曲库' },
    ...playlists
      .filter((p) => !p.system && p.id !== 'system-recommendations')
      .map((p) => ({ value: 'list:' + p.id, label: '歌单 · ' + p.name })),
  ]
  const { share, busy, error, expired } = view
  const sharing = active(share)
  const selected = choices.find((c) => c.value === scope)
  const currentScope =
    share.playlistId === undefined
      ? scope
      : share.playlistId === null
        ? 'all'
        : 'list:' + share.playlistId
  const pairing = share.status === 'pending'
  const started = sharing || !!busy || !!error

  return (
    <Dialog
      open={open}
      onOpenChange={(_, data) => {
        if (data.open) {
          setScope(
            current && choices.some((c) => c.value === 'list:' + current) ? 'list:' + current : '',
          )
          setAddress('')
          setAddresses(undefined)
        }
        setView({ share: closed })
        setOpen(data.open)
      }}
    >
      <DialogTrigger disableButtonEnhancement>
        <Button
          className="lan-trigger"
          size="small"
          appearance="subtle"
          aria-label="同步到手机"
          title="同步到手机"
          icon={<Smartphone size={17} />}
        >
          <span className="lan-share-label">同步到手机</span>
        </Button>
      </DialogTrigger>
      <DialogSurface className="component-popup lan-share">
        <DialogBody>
          <DialogTitle>同步到手机</DialogTitle>
          <DialogContent className="lan-share-content">
            {!started && (
              <>
                <p>仅共享所选范围内可用的本地歌曲。电脑确认配对后可查看清单、保存音频。</p>
                <label htmlFor="lan-scope">同步范围</label>
                <ChoiceDropdown
                  id="lan-scope"
                  aria-label="同步范围"
                  value={scope}
                  choices={choices}
                  onChange={setScope}
                />
                <label htmlFor="lan-address">与手机在同一网络的电脑地址</label>
                {addresses?.length ? (
                  <ChoiceDropdown
                    id="lan-address"
                    aria-label="电脑地址"
                    value={address}
                    choices={addresses.map((value) => ({ value, label: value }))}
                    onChange={setAddress}
                  />
                ) : (
                  <p role="status">
                    {addresses ? '没有可用的局域网地址，请连接网络后重新打开。' : '正在读取地址…'}
                  </p>
                )}
                <p role="status">
                  {expired
                    ? '共享已过期，请重新开启。'
                    : share.status === 'denied'
                      ? '已拒绝配对。'
                      : selected
                        ? '即将共享：' + selected.label
                        : '请先选择本地曲库或一张歌单。'}
                </p>
              </>
            )}
            {busy === 'starting' && <p role="status">正在准备本地歌曲…</p>}
            {busy === 'stopping' && <p role="status">正在停止共享…</p>}
            {sharing && (
              <>
                <p>
                  {choices.find((c) => c.value === currentScope)?.label ?? '已选范围'} ·{' '}
                  {share.count} 首 · {(share.size / 1048576).toFixed(1)} MiB
                </p>
                <p>
                  {share.address ?? address} · {new Date(share.expiresAt).toLocaleTimeString()} 到期
                </p>
                {share.status === 'waiting' && share.link && <Pairing link={share.link} />}
                {pairing && (
                  <div role="status">
                    请当面核对手机上的六位验证码。不同或不认识该设备时，请拒绝。
                    <strong className="lan-code">{share.code}</strong>
                  </div>
                )}
                {share.status === 'ready' && (
                  <p role="status">已允许这台手机同步。请在手机上选择要保存的内容。</p>
                )}
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <div className="lan-actions">
              {!started && (
                <Button
                  appearance="primary"
                  disabled={!selected || !address}
                  onClick={() =>
                    void session.current?.start(address, scope === 'all' ? null : scope.slice(5))
                  }
                >
                  确认并开启共享
                </Button>
              )}
              {pairing && (
                <>
                  <Button disabled={!!busy} onClick={() => void session.current?.deny()}>
                    拒绝
                  </Button>
                  <Button
                    appearance="primary"
                    disabled={!!busy || !!error || !/^\d{6}$/.test(share.code ?? '')}
                    onClick={() => void session.current?.approve(share.code ?? '')}
                  >
                    核对一致，允许同步
                  </Button>
                </>
              )}
              {started && (
                <Button disabled={busy === 'stopping'} onClick={() => void session.current?.stop()}>
                  {busy === 'starting' || share.status === 'waiting' ? '取消等待' : '停止共享'}
                </Button>
              )}
              <DialogTrigger action="close" disableButtonEnhancement>
                <Button>{started ? '停止并关闭' : '关闭'}</Button>
              </DialogTrigger>
            </div>
          </DialogContent>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  )
}
