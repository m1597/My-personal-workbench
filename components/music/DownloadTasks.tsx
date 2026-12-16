import { useEffect, useState } from 'react'
import { Button, Popover, PopoverSurface, PopoverTrigger } from '@fluentui/react-components'
import { Download } from 'lucide-react'
import './download-tasks.css'

type Batch = { targetCount: number | null; state: string | null; message: string | null }
// 每条任务独立反馈，列表轮询成功不代表用户操作成功。
function TaskAction({ id, failures }: { id: string; failures?: number }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  async function run() {
    if (pending) return
    setPending(true)
    setError('')
    setMessage('')
    try {
      if (failures) {
        const { queued, skipped } = await window.music.retryDownloadTask(id)
        setMessage(`已排队 ${queued} 首 · 跳过 ${skipped} 首`)
      } else {
        await window.music.cancelDownloadTask(id)
        setMessage('已请求取消')
      }
    } catch {
      setError(failures ? '无法重试下载' : '取消下载失败')
    } finally {
      setPending(false)
    }
  }
  return (
    <>
      <Button size="small" disabled={pending} onClick={() => void run()}>
        {failures ? `仅重试失败项（${failures}）` : '取消下载'}
      </Button>
      {error && <small role="alert">{error}</small>}
      {message && <small role="status">{message}</small>}
    </>
  )
}
export function DownloadTasks({ batch, saved }: { batch?: Batch; saved: number }) {
  const [open, setOpen] = useState(false)
  const [tasks, setTasks] = useState<Awaited<ReturnType<typeof window.music.downloadTasks>>>([])
  const [error, setError] = useState('')
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    if (!open) return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const refresh = async () => {
      try {
        const list = await window.music.downloadTasks()
        if (alive) {
          setTasks(list)
          setError('')
          setLoaded(true)
        }
      } catch {
        if (alive) setError('无法读取下载任务')
      } finally {
        if (alive) timer = setTimeout(refresh, 500)
      }
    }
    void refresh()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [open])
  return (
    <Popover open={open} onOpenChange={(_, data) => setOpen(data.open)} positioning="below-end">
      <PopoverTrigger disableButtonEnhancement>
        <Button
          size="small"
          appearance="subtle"
          aria-label="下载任务"
          data-guide-anchor="tasks"
          title="下载任务"
          icon={<Download size={17} />}
        />
      </PopoverTrigger>
      <PopoverSurface className="component-popup download-tasks" aria-label="下载任务">
        <strong>下载任务</strong>
        {!!batch?.targetCount && (
          <section>
            <b>智能推荐</b>
            <span>
              已下载 {saved}/{batch.targetCount} 首
            </span>
            <small>
              {batch.message ||
                (batch.state === 'running'
                  ? '正在处理推荐'
                  : batch.state === 'completed'
                    ? '已完成'
                    : batch.state === 'cancelled'
                      ? '已终止'
                      : '')}
            </small>
          </section>
        )}
        {tasks.map((task) => (
          <section key={task.id}>
            <b>{task.title}</b>
            <span>{task.status}</span>
            {task.detail && <small>{task.detail}</small>}
            {task.lyrics?.length ? (
              <details>
                <summary>歌词结果（最多显示 50 首）</summary>
                {task.lyrics.map(({ id, line }) => (
                  <small key={id}>{line}</small>
                ))}
              </details>
            ) : null}
            {!!task.failedIds?.length && ['含失败项', '下载失败'].includes(task.status) && (
              <TaskAction id={task.id} failures={task.failedIds.length} />
            )}
            {task.status === '下载中' && <TaskAction id={task.id} />}
          </section>
        ))}
        {error ? (
          <p role="alert">{error}</p>
        ) : (
          !batch?.targetCount && !tasks.length && <p>{loaded ? '暂无下载任务' : '正在读取…'}</p>
        )}
      </PopoverSurface>
    </Popover>
  )
}
