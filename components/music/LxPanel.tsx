import { Dropdown, Option } from '../../src/renderer/src/app/SharedDropdown'
import { useMusicFeedback } from './musicFeedback'
import { OnlineSongRow, RowPlay } from './OnlineSongRow'
import { SongCredits } from './SongCredits'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Checkbox, Switch, Tab, TabList } from '@fluentui/react-components'
import { DiscoveryInput } from './DiscoveryInput'
import { guardSearchEnter } from './searchSubmit'
import { X } from 'lucide-react'
import './search.css'
import { formatTime } from './LibraryPane'
import {
  type Versions,
  versionSuffix,
  skipReason,
  isCover,
  recordingGroups,
  recordingSelection,
} from './recordingSelection'
export type { Versions } from './recordingSelection'
function ResultCover({ item }: { item: Versions['items'][number] }) {
  const image = useRef<HTMLImageElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if ((!item.hasCover && !item.localId) || !image.current) return
    let live = true
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      observer.disconnect()
      const cover = item.localId ? window.music.trackCover(item.localId) : Promise.resolve(null)
      void cover
        .then((local) => local || (item.hasCover ? window.music.searchCover(item.key) : null))
        .then((value) => {
          if (live) setUrl(value)
        })
        .catch(() => {})
    })
    observer.observe(image.current)
    return () => {
      live = false
      observer.disconnect()
    }
  }, [item.key, item.hasCover, item.localId])
  return (
    <img
      ref={image}
      className="search-cover"
      src={url || './default-cover.png'}
      alt=""
      onError={url ? () => setUrl(null) : undefined}
    />
  )
}
const versionLabel = /(?:伴奏|现场|現場|翻唱|\blive\b|\bcover\b|\binstrumental\b)/iu
function recordingName(title: string) {
  const suffix = versionSuffix(title)
  const label = suffix?.label ?? ''
  if (!suffix || !versionLabel.test(label)) return <strong>{title}</strong>
  const base = title.slice(0, suffix.index).trim()
  return base ? (
    <strong>
      {base} <span className="search-version">{label}</span>
    </strong>
  ) : (
    <strong>{title}</strong>
  )
}
type Operation = 'search' | 'pending' | { downloadId: string }
export function DownloadPane({
  query,
  setQuery,
  onPlay,
  onAdd,
  refresh,
  preferredQuality = '320k',
}: {
  query: string
  setQuery(value: string): void
  onPlay: (key: string, quality?: string) => Promise<void>
  onAdd: (playlist: string, key: string) => Promise<boolean>
  refresh: () => Promise<void>
  preferredQuality?: string
}) {
  const feedback = useMusicFeedback()
  const [name, setName] = useState(''),
    [result, setResult] = useState<Versions>(),
    [quality, setQuality] = useState(''),
    [status, setStatus] = useState(''),
    [operation, setOperation] = useState<'idle' | Operation>('idle')
  const busy = operation !== 'idle'
  const [platform, setPlatform] = useState('wy')
  const sourceId = useRef<string | null>(null)
  const [available, setAvailable] = useState<string[]>()
  const platforms = { wy: '网易云音乐', tx: 'QQ 音乐', kg: '酷狗音乐' }
  const unsupported = available && !available.includes(platform)
  const hasQuery = Boolean(query.trim())
  const searchable = hasQuery && query.trim().length <= 256
  const [history, setHistory] = useState<string[]>([])
  const host = window.music
  async function changeHistory(action: 'list' | 'add' | 'remove' | 'clear', word?: string) {
    const words = await host.searchHistory(action, word)
    if (live.current) setHistory(words)
  }
  const live = useRef(true)
  async function act(fn: () => Promise<void>, scope: Operation = 'search') {
    setOperation(scope)
    setStatus('')
    try {
      await fn()
    } catch (e) {
      if (live.current) setStatus(feedback.error(e))
    } finally {
      if (live.current) setOperation('idle')
    }
  }
  async function search(target = platform, keyword = query) {
    setResult(undefined)
    void changeHistory('add', keyword.trim()).catch(() => {})
    const found = await host.lxSearch({ title: keyword.trim(), artist: '' }, target)
    if (!live.current) return
    setResult(found)
    setQuality(found.quality.includes(preferredQuality) ? preferredQuality : found.quality[0])
    if (!found.items.length)
      setStatus(feedback.text('没有找到匹配版本', 'No matching recordings found'))
  }
  useEffect(() => {
    live.current = true
    void host
      .searchHistory()
      .then((words) => {
        if (live.current) setHistory(words)
      })
      .catch(() => {})
    const load = () =>
      void host
        .lxSources()
        .then((data) => {
          if (!live.current) return
          const active = data.installed.find((entry) => entry.id === data.active)
          setName(active?.name ?? '')
          setAvailable(active?.searchPlatforms)
          if (sourceId.current !== data.active) {
            sourceId.current = data.active
            setResult(undefined)
            setStatus('')
          }
        })
        .catch(() => {
          if (live.current) setStatus('无法读取音乐源')
        })
    load()
    const stopSaved = host.onRecordingsSaved((saved) => {
      const indexed = new Map(saved.map((entry) => [entry.onlineId, entry.localId]))
      setResult(
        (prev) =>
          prev && {
            ...prev,
            items: prev.items.map((row) =>
              indexed.has(row.onlineId) ? { ...row, localId: indexed.get(row.onlineId) } : row,
            ),
          },
      )
    })
    const unsubscribe = host.onSourcesChanged(load)
    return () => {
      live.current = false
      unsubscribe()
      stopSaved()
      void host.lxCancel('search').catch(() => {})
    }
  }, [])
  function versionRow(item: Recording, check: React.ReactNode) {
    return (
      <OnlineSongRow
        key={item.key}
        className="search-recording"
        localId={item.localId}
        busy={busy}
        canPlay={item.canPlay !== false && item.quality?.length !== 0}
        canDownload={!skipReason(item, quality)}
        play={() => void act(() => onPlay(item.key), 'pending')}
        download={() => {
          const downloadId = crypto.randomUUID()
          void act(
            async () => {
              const result = await host.lxDownload(item.key, quality, true, downloadId)
              if (result) {
                const via =
                  result.sources.length > 1
                    ? feedback.text(' · 自动换源：', ' · Switched source: ') +
                      result.sources.join(' → ')
                    : ''
                setStatus(
                  feedback.text('已下载并入库 · ', 'Downloaded to library · ') +
                    result.file +
                    via +
                    (result.lyric ? ' · 歌词' + result.lyric : ''),
                )
                if (result.localId)
                  setResult(
                    (previous) =>
                      previous && {
                        ...previous,
                        items: previous.items.map((row) =>
                          row.key === item.key ? { ...row, localId: result.localId } : row,
                        ),
                      },
                  )
                setOperation('pending')
                await refresh()
              }
            },
            { downloadId },
          )
        }}
        add={(id, name) =>
          void act(async () => {
            const added = await onAdd(id, item.key)
            if (live.current) setStatus(feedback.membership(name, added))
          }, 'pending')
        }
      >
        {check}
        <div className="search-play-cover">
          <ResultCover item={item} />
          <RowPlay
            id={item.onlineId}
            title={item.title}
            disabled={busy || item.canPlay === false || item.quality?.length === 0}
            play={() => void act(() => onPlay(item.key), 'pending')}
          />
        </div>
        <div className="search-track">
          {recordingName(item.title)}
          <small>{skipReason(item, quality)}</small>
          <small>
            <SongCredits song={item} />
          </small>
        </div>
        <small className="search-duration">
          {item.duration ? formatTime(item.duration) : '时长未知'}
        </small>
      </OnlineSongRow>
    )
  }
  return (
    <section className="lx-panel" aria-label="搜索音乐">
      <div className="search-controls" data-query={hasQuery}>
        <form
          className="download-search"
          onKeyDownCapture={guardSearchEnter}
          onSubmit={(e) => {
            e.preventDefault()
            if (!busy && name && searchable && !unsupported) void act(() => search())
          }}
        >
          <DiscoveryInput
            ai={false}
            value={query}
            disabled={busy}
            edit={(value) => {
              setQuery(value)
              setResult(undefined)
              setStatus('')
            }}
          />
          <Button
            type="submit"
            appearance="primary"
            disabled={!name || !searchable || busy || unsupported}
          >
            搜索
          </Button>
        </form>
        <TabList
          className="search-platforms"
          size="small"
          aria-label="搜索平台"
          selectedValue={platform}
          onTabSelect={(_, data) => {
            const next = String(data.value)
            if (next === platform || busy) return
            setPlatform(next)
            setResult(undefined)
            setStatus('')
            if (name && searchable && (!available || available.includes(next)))
              void act(() => search(next))
          }}
        >
          <Tab value="wy" disabled={busy}>
            网易云音乐
          </Tab>
          <Tab value="tx" disabled={busy}>
            QQ 音乐
          </Tab>
          <Tab value="kg" disabled={busy}>
            酷狗音乐
          </Tab>
        </TabList>
        {hasQuery && !searchable && <p>在线搜索关键词最多 256 字。</p>}
        {!name && hasQuery && <p>正在等待可用音乐源，连接网络后会自动检查。</p>}
        {unsupported && (
          <p role="status">
            当前音乐源不支持{platforms[platform as keyof typeof platforms]}
            的搜索和下载，请更换音乐源。
          </p>
        )}
        {history.length > 0 && (
          <section className="search-history" aria-label="最近搜索">
            <header>
              <h2>最近搜索</h2>
              <Button
                disabled={busy}
                size="small"
                appearance="subtle"
                onClick={() => void act(() => changeHistory('clear'), 'pending')}
              >
                清空
              </Button>
            </header>
            <div>
              {history.map((word) => (
                <span key={word}>
                  <Button
                    size="small"
                    appearance="subtle"
                    disabled={busy || !name || unsupported}
                    onClick={() => {
                      setQuery(word)
                      void act(() => search(platform, word))
                    }}
                  >
                    {word}
                  </Button>
                  <Button
                    size="small"
                    appearance="subtle"
                    aria-label={'删除搜索词 ' + word}
                    disabled={busy}
                    icon={<X size={13} />}
                    onClick={() => void act(() => changeHistory('remove', word), 'pending')}
                  />
                </span>
              ))}
            </div>
          </section>
        )}
      </div>
      {busy ? (
        <div role="status">
          正在处理…{' '}
          {(operation === 'search' || typeof operation === 'object') && (
            <Button
              size="small"
              onClick={() =>
                void (
                  operation === 'search'
                    ? host.lxCancel('search')
                    : host.cancelDownloadTask(operation.downloadId)
                ).catch(() => setStatus('取消失败，请重试'))
              }
            >
              取消
            </Button>
          )}
        </div>
      ) : null}
      {result && result.items.length > 0 && (
        <>
          <div className="search-result-head">
            <label htmlFor="lx-quality">
              下载音质{' '}
              <Dropdown
                id="lx-quality"
                size="small"
                value={quality}
                selectedOptions={[quality]}
                onOptionSelect={(_, data) => {
                  if (data.optionValue) setQuality(data.optionValue)
                }}
              >
                {result.quality.map((q) => (
                  <Option key={q} value={q}>
                    {q}
                  </Option>
                ))}
              </Dropdown>
            </label>
            {result.partial && <small>后续结果暂时不可用</small>}
          </div>
          <RecordingPicker
            key={result.items[0].key}
            items={result.items}
            quality={quality}
            row={versionRow}
          />
        </>
      )}
      {status && <p role="status">{status}</p>}
    </section>
  )
}

type Recording = Versions['items'][number]
function RecordingPicker({
  items,
  quality,
  row,
}: {
  items: Recording[]
  quality?: string
  row: (item: Recording, check: React.ReactNode) => React.ReactNode
}) {
  const [show, setShow] = useState(() => localStorage.getItem('fitbay.music.showCovers') !== 'off')
  const [picked, setPicked] = useState(new Set<string>())
  const [open, setOpen] = useState(new Set<string>())
  const [status, setStatus] = useState('')
  const [pending, setPending] = useState(false)
  const groups = useMemo(() => recordingGroups(items, show, quality), [items, show, quality])
  const { selected, defaults, all } = recordingSelection(groups, picked, open, quality)
  function toggle(set: Set<string>, key: string) {
    const next = new Set(set)
    if (!next.delete(key)) next.add(key)
    return next
  }
  async function submit() {
    setPending(true)
    try {
      const result = await window.music.queueRecordings(
        selected.map((item) => item.key),
        quality,
      )
      setStatus(
        '已排队 ' +
          result.queued +
          ' 首 · 跳过 ' +
          result.skipped +
          ' 首 ' +
          result.reasons.join('、'),
      )
      setPicked(new Set())
    } catch {
      setStatus('无法加入下载队列，请重新选择录音')
    } finally {
      setPending(false)
    }
  }
  function render(item: Recording) {
    const reason = skipReason(item, quality)
    return row(
      item,
      <Checkbox
        aria-label={'选择' + item.title + ' · ' + item.artist}
        title={reason || '选择录音'}
        disabled={pending || !!reason}
        checked={!reason && picked.has(item.key)}
        onChange={() => setPicked(toggle(picked, item.key))}
      />,
    )
  }
  return (
    <>
      <div className="recording-tools">
        {quality && (
          <Switch
            label="显示翻唱"
            checked={show}
            onChange={(_, data) => {
              setShow(data.checked)
              localStorage.setItem('fitbay.music.showCovers', data.checked ? 'on' : 'off')
              if (!data.checked)
                setPicked(
                  new Set(
                    items
                      .filter((item) => !isCover(item) && picked.has(item.key))
                      .map((item) => item.key),
                  ),
                )
            }}
          />
        )}
        <Button
          size="small"
          disabled={pending || !defaults.length}
          onClick={() =>
            setPicked(all ? new Set() : new Set([...picked, ...defaults.map((item) => item.key)]))
          }
        >
          {all ? '取消全选' : '全选可下载项'}
        </Button>
        <Button
          size="small"
          appearance="primary"
          disabled={pending || !selected.length}
          onClick={() => void submit()}
        >
          下载所选（{selected.length}）
        </Button>
        <small>
          {groups.length} 首 · {groups.reduce((total, g) => total + g.items.length, 0)} 个版本
        </small>
      </div>
      {quality && !show && items.length > 0 && !groups.length && (
        <small role="status">当前结果均为翻唱，打开“显示翻唱”可查看。</small>
      )}
      {!!selected.length && (
        <section className="recording-review" aria-label="下载清单">
          {selected.map((item) => (
            <small key={item.key}>
              {[item.title, item.artist, item.album, quality ?? item.quality?.[0]]
                .filter(Boolean)
                .join(' · ')}
            </small>
          ))}
        </section>
      )}
      {status && <small role="status">{status}</small>}
      <ul>
        {groups.map((group) => {
          const key = group.items[0].key
          if (group.items.length === 1) return render(group.items[0])
          const expanded = open.has(key)
          const chosen = group.items.filter(
            (item) => picked.has(item.key) && !skipReason(item, quality),
          )
          const main =
            chosen[0] ?? group.items.find((item) => !skipReason(item, quality)) ?? group.items[0]
          const count = chosen.length
          return (
            <li key={key} className="recording-group">
              <Button
                size="small"
                appearance="subtle"
                aria-expanded={expanded}
                onClick={() => setOpen(toggle(open, key))}
              >
                {expanded ? '收起' : '展开'} {group.items.length} 个版本
                {count ? ' · 已选 ' + count : ''}
              </Button>
              <ul>{expanded ? group.items.map(render) : render(main)}</ul>
            </li>
          )
        })}
      </ul>
    </>
  )
}

export function CandidatePane({
  batch,
  count,
  saved,
  onPlay,
  onAdd,
}: {
  batch: string
  count: number
  saved: number
  onPlay: (key: string) => Promise<void>
  onAdd: (id: string, key: string) => Promise<boolean>
}) {
  const feedback = useMusicFeedback()
  const [items, setItems] = useState<Recording[]>()
  const [attempt, setAttempt] = useState(0)
  const [readError, setReadError] = useState('')
  const [status, setStatus] = useState('')
  useEffect(() => {
    if (!count && !saved) return
    let live = true
    void window.music
      .batchRecordings(batch)
      .then((rows) => {
        if (!live) return
        setReadError('')
        setItems(rows)
      })
      .catch(() => {
        if (!live) return
        setItems([])
        setStatus('')
        setReadError(attempt ? '仍无法读取候选，请重新匹配录音。' : '暂时无法读取推荐候选。')
      })
    return () => {
      live = false
    }
  }, [batch, count, saved, attempt])
  function row(item: Recording, check: React.ReactNode) {
    const play = () => void onPlay(item.key).catch(() => setStatus('暂时无法试听此版本'))
    return (
      <OnlineSongRow
        key={item.key}
        className="search-recording"
        localId={item.localId}
        busy={false}
        canPlay={item.canPlay}
        play={play}
        add={(id, name) =>
          void onAdd(id, item.key)
            .then((added) => setStatus(feedback.membership(name, added)))
            .catch(() => setStatus('无法加入歌单'))
        }
      >
        {check}
        <RowPlay id={item.onlineId} title={item.title} play={play} disabled={!item.canPlay} />
        <div className="search-track">
          {recordingName(item.title)}
          <small>
            {[item.artist, item.album, item.quality?.[0], skipReason(item) || '可下载']
              .filter(Boolean)
              .join(' · ')}
          </small>
        </div>
        <small>{item.duration ? formatTime(item.duration) : ''}</small>
      </OnlineSongRow>
    )
  }
  return (
    <section className="lx-panel candidate-panel" aria-label="推荐候选">
      {!items ? (
        <small role="status">正在读取推荐候选…</small>
      ) : !items.length ? (
        <div className="recording-tools">
          <small role="status">{readError || '暂无可用候选，请重新匹配录音。'}</small>
          <Button
            size="small"
            onClick={() => {
              setItems(undefined)
              setStatus('')
              setAttempt((n) => n + 1)
            }}
          >
            重新读取
          </Button>
        </div>
      ) : (
        <>
          <RecordingPicker items={items} row={row} />
          {status && <small role="status">{status}</small>}
        </>
      )}
    </section>
  )
}
