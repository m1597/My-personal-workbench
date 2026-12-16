import { useMusicFeedback } from './musicFeedback'
import { songRow, creditClick } from './songRow'
import { ArtistLinks } from './SongCredits'
import { PlaylistImportDialog, usePlaylistImport } from './PlaylistImport'
import { guardSearchEnter } from './searchSubmit'
import {
  useSidebarSorting,
  useGroupSorting,
  orderedSidebarItems,
  type SidebarSorting,
} from './SidebarSorting'
import { PlaylistSortMenu, type Playlist, type PlaylistSorting } from './PlaylistSortMenu'
export type { Playlist } from './PlaylistSortMenu'
import {
  LibraryCatalogPage,
  useCatalogNavigation,
  albumArtist,
  knownAlbum,
} from './LibraryCatalogPage'
import { TimedPlaylist } from './TimedPlaylist'
import { TrackMenu } from './TrackMenu'
import { AlbumBrowser } from './AlbumBrowser'
import { PlaylistDownload } from './PlaylistDownload'
import { PlaylistCover } from './PlaylistCover'
import { InfrequentTracks } from './InfrequentTracks'
import { RecentHistory } from './LibraryTools'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  Checkbox,
  Dialog,
  DialogSurface,
  DialogBody,
  DialogTitle,
  DialogContent,
  DialogActions,
  Menu,
  MenuTrigger,
  MenuPopover,
  MenuList,
  MenuItem,
  Input,
  Popover,
  PopoverSurface,
  PopoverTrigger,
} from '@fluentui/react-components'
import {
  Folder,
  FileOutput,
  Download,
  Plus,
  ListMusic,
  ListPlus,
  PanelLeft,
  Music2,
  Play,
  Search,
  Sparkles,
  ArrowRight,
  Trash2,
  Pause,
  FolderSearch,
  Heart,
  History,
} from 'lucide-react'
type FolderEntry = { id: string; name: string }
export type LocalTrack = {
  id: string
  title: string
  artist: string
  artistCredits?: import('./SongCredits').ArtistCredit[]
  folder: FolderEntry | null
  album: string
  albumArtist?: string | null
  duration: number
  discNumber: number | null
  trackNumber: number | null
  recommendationSource?: string
  notInterested?: boolean
  listed: number
  available: number
  observedAt: number
  hiddenFromRecent?: number
  lastHeardAt: number | null
  size: number | null
  favoritedAt?: number
  favorite: number
  origin: 'local' | 'download' | 'daily'
  playCount: number
}
export type ImportJob = {
  started?: boolean
  running: boolean
  added: number
  duplicates: number
  failed: number
  cancelled: boolean
}
export type OnlineTrack = Pick<
  LocalTrack,
  'id' | 'title' | 'artist' | 'artistCredits' | 'album' | 'duration' | 'available'
> & { origin: 'online'; localCopy: string | null }
export type SelectionDownload = {
  id: string
  status: 'saved' | 'skipped' | 'failed'
  error?: string
}
export type PlaylistTrack = LocalTrack | OnlineTrack
export const formatTime = (t: number) =>
  Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0')
interface Props extends SidebarSorting, PlaylistSorting {
  scope: 'library' | 'playlists'
  missing: ReturnType<typeof import('./useMissingLyrics').useMissingLyrics>
  releaseActions: import('./ReleaseCatalog').ReleaseActions
  albumRevision: number
  favorite: (id: string, value: boolean) => Promise<unknown>
  addFavorites: (ids: string[]) => Promise<number | null>
  refreshDownloads: () => Promise<void>
  downloadSelected: (ids: string[]) => Promise<SelectionDownload[]>
  rows: PlaylistTrack[]
  onlineSongs: OnlineTrack[]
  members: PlaylistTrack[]
  recentImports: boolean
  setRecentImports: (value: boolean) => void
  tracks: LocalTrack[]
  playlists: Playlist[]
  collection: string
  days: number
  changeDays: (days: number) => void
  select: (id: string) => void
  create: (name: string, tracks?: string[]) => Promise<boolean>
  membership: (list: string, ids: string | string[], added: boolean) => Promise<boolean>
  total: number
  librarySearch: ReturnType<typeof import('./useLibrarySearch').useLibrarySearch>
  search: string
  setSearch: (v: string) => void
  job?: ImportJob
  active: string
  playing: boolean
  play: (id: string, queue?: string[]) => void
  importLocal: (mode: 'files' | 'folder') => void
  cancel: () => void
  relocate: (id: string) => void
  onQueue: (id: string, next: boolean) => void
  dismiss: (id: string) => void
  playRow: (id: string) => void
  queueAlbumNext: (ids: string[]) => void
  playAlbum: (id: string, queue: string[], wholeAlbum?: boolean) => void
  error: string
  remove: (id: string | string[], trash: boolean) => Promise<boolean>
  renameList: (id: string, name: string) => Promise<boolean>
  exportList: (id: string) => Promise<boolean>
  deleteList: (id: string) => Promise<boolean>
  openFolder: (id: string) => void
  removeFolder: (id: string) => Promise<boolean>
}
export function LibraryPane({
  scope,
  missing,
  releaseActions,
  albumRevision,
  favorite,
  addFavorites,
  downloadSelected,
  refreshDownloads,
  tracks,
  playlists,
  sidebarOrder,
  moveSidebarItem,
  setPlaylistSort,
  movePlaylistTrack,
  collection,
  days,
  changeDays,
  select,
  create,
  membership,
  rows,
  onlineSongs,
  members,
  recentImports,
  setRecentImports,
  total,
  librarySearch,
  search,
  setSearch,
  job,
  active,
  playing,
  play,
  importLocal,
  cancel,
  relocate,
  remove,
  error,
  playRow,
  playAlbum,
  queueAlbumNext,
  onQueue,
  dismiss,
  renameList,
  deleteList,
  exportList,
  removeFolder,
  openFolder,
}: Props) {
  const feedback = useMusicFeedback()
  const [limit, setLimit] = useState(100)
  const [albumView, setAlbumView] = useState(false)
  const showAlbums = collection === 'all' && albumView
  const [selection, setSelection] = useState<Set<string> | null>(null)
  const resultList = useRef<HTMLUListElement>(null)
  const keyboardResults = Boolean(search.trim() && !librarySearch.enabled && !selection)
  function focusResult(index: number) {
    const target = Math.max(0, Math.min(index, rows.length - 1))
    const focus = () =>
      resultList.current?.querySelectorAll<HTMLElement>('.library-row')[target]?.focus()
    if (target >= limit) {
      setLimit(target + 100)
      requestAnimationFrame(focus)
    } else focus()
  }
  const [batchBusy, setBatchBusy] = useState(false)
  const [downloads, setDownloads] = useState<SelectionDownload[]>([])
  const failedDownloads = new Map(
    downloads.filter((r) => r.status === 'failed').map((r) => [r.id, r.error]),
  )
  const [favoriteResult, setFavoriteResult] = useState<{ selection: Set<string>; text: string }>()
  const [dragError, setDragError] = useState('')
  const selectedIds = useMemo(
    () => (selection ? rows.filter((t) => selection.has(t.id)).map((t) => t.id) : []),
    [selection, rows],
  )
  const userPlaylists = playlists.filter((list) => !list.system)
  const downloadable = rows.some(
    (r) => r.origin === 'online' && !r.localCopy && selection?.has(r.id),
  )
  const [lyricResult, setLyricResult] = useState('')
  async function repairLyrics(ids: string[]) {
    if (batchBusy || !ids.length) return
    setBatchBusy(true)
    setLyricResult('正在补取歌词…')
    try {
      const results = missing.ids ? await missing.repair(ids) : await window.music.repairLyrics(ids)
      const counts = new Map<string, number>()
      for (const { status } of results) counts.set(status, (counts.get(status) ?? 0) + 1)
      setLyricResult(
        '歌词 · ' + [...counts].map(([status, n]) => status + ' ' + n + ' 首').join(' · '),
      )
    } catch {
      setLyricResult('补取失败，请稍后重试（每次最多 1000 首）')
    } finally {
      setBatchBusy(false)
    }
  }
  async function download(ids = selectedIds) {
    if (batchBusy || !ids.length) return
    setBatchBusy(true)
    setDownloads([])
    try {
      setDownloads(await downloadSelected(ids))
    } finally {
      setBatchBusy(false)
    }
  }
  const batchFavorite = async () => {
    if (batchBusy || !selection || !selectedIds.length) return
    setBatchBusy(true)
    setFavoriteResult(undefined)
    try {
      const added = await addFavorites(selectedIds)
      if (added !== null)
        setFavoriteResult({
          selection,
          text: feedback.text(
            `新增收藏 ${added} 首，原已收藏 ${selectedIds.length - added} 首`,
            `Favorites · ${added} added, ${selectedIds.length - added} already saved`,
          ),
        })
    } finally {
      setBatchBusy(false)
    }
  }
  const batchMembership = async (id: string, added: boolean) => {
    if (batchBusy || !selectedIds.length) return
    setBatchBusy(true)
    try {
      if (await membership(id, selectedIds, added)) setSelection(null)
    } finally {
      setBatchBusy(false)
    }
  }
  const sentinel = useRef<HTMLLIElement>(null)
  useEffect(() => {
    const target = sentinel.current
    if (showAlbums || !target || limit >= rows.length) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setLimit((n) => n + 100)
      },
      { root: target.closest('.music-scroll'), rootMargin: '400px' },
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [limit, rows.length, showAlbums])
  const [sidebar, setSidebar] = useState(false)
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [initialMembers, setInitialMembers] = useState<string[]>([])
  const [memberQuery, setMemberQuery] = useState('')
  const [memberLimit, setMemberLimit] = useState(100)
  const initialSelection = new Set(initialMembers)
  const candidates = creating
    ? tracks.filter(
        (t) =>
          t.listed &&
          [t.title, t.artist, t.album].some((v) =>
            v.toLocaleLowerCase().includes(memberQuery.trim().toLocaleLowerCase()),
          ),
      )
    : []
  const [action, setAction] = useState<{
    kind: 'rename' | 'deleteList' | 'folder' | 'song' | 'batch'
    ids?: string[]
    id: string
    name: string
  }>()
  const remainingIds = useMemo(() => {
    if (!action?.ids) return undefined
    const present = new Set(tracks.map((track) => track.id))
    return action.ids.filter((id) => present.has(id))
  }, [action, tracks])
  const [editName, setEditName] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [failedAction, setFailedAction] = useState<typeof action>()
  const saving = useRef(false)
  const confirm = async (task: () => Promise<unknown>) => {
    if (saving.current) return
    setFailedAction(undefined)
    saving.current = true
    setSubmitting(true)
    try {
      if (await task()) setAction(undefined)
      else setFailedAction(action)
    } finally {
      saving.current = false
      setSubmitting(false)
    }
  }
  const folders = useMemo(() => {
    const entries = new Map<string, FolderEntry>()
    for (const { folder } of tracks) if (folder) entries.set(folder.id, folder)
    return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [tracks])
  const sortable = useSidebarSorting(moveSidebarItem)
  const sortableTrack = useGroupSorting(movePlaylistTrack, 'application/x-fitbay-playlist-track')
  const currentPlaylist = playlists.find((p) => p.id === collection)
  const currentFolder = folders.find((f) => f.id === collection)
  const heading = currentPlaylist?.name ?? currentFolder?.name ?? '全部歌曲'
  const playlistPage = scope === 'playlists'
  const importer = usePlaylistImport(playlistPage, !playlistPage)
  const playableMembers = playlistPage
    ? (librarySearch.ids ? rows : members).filter((t) => t.available).map((t) => t.id)
    : []
  const { locations, layout, openCatalog, catalogBack } = useCatalogNavigation()
  const choose = (id: string) => {
    missing.clear()
    setLyricResult('')
    setAlbumView(false)
    setSelection(null)
    select(id)
    setSidebar(false)
    setLimit(100)
    sentinel.current?.closest('.music-scroll')?.scrollTo(0, 0)
  }
  const collectionHeading = (
    <div>
      <h2>
        {currentFolder ? '文件夹 / ' : scope === 'playlists' ? '歌单 / ' : ''}
        {collection === 'favorites' ? '我的收藏' : heading}
      </h2>
      <small>{search || missing.ids ? rows.length + ' / ' + total : total} 首歌曲</small>
      {playlistPage && (
        <small>总时长 {formatTime(members.reduce((sum, row) => sum + row.duration, 0))}</small>
      )}
    </div>
  )
  const library = (
    <div
      ref={(el) => {
        layout.current = el
      }}
      className="library-layout"
      style={locations.length ? { display: 'none' } : undefined}
      {...importer.drop}
    >
      <Button
        size="small"
        appearance="subtle"
        className="library-nav-toggle"
        icon={<PanelLeft size={15} />}
        aria-expanded={sidebar}
        onClick={() => setSidebar(!sidebar)}
      >
        {scope === 'library' ? '曲库导航' : '歌单导航'}
      </Button>
      <aside
        className="library-sidebar"
        data-open={sidebar}
        aria-label={scope === 'library' ? '曲库分类' : '歌单分类'}
      >
        {scope === 'library' ? (
          <>
            <Button
              appearance="subtle"
              aria-pressed={collection === 'all'}
              size="small"
              icon={<Music2 size={16} />}
              onClick={() => choose('all')}
            >
              全部歌曲
            </Button>
            <Button
              appearance="subtle"
              aria-pressed={collection === 'infrequent'}
              size="small"
              icon={<ListMusic size={16} />}
              onClick={() => choose('infrequent')}
            >
              重温旧曲
            </Button>
            <Button
              appearance="subtle"
              aria-pressed={collection === 'recent'}
              size="small"
              icon={<History size={16} />}
              onClick={() => choose('recent')}
            >
              最近播放
            </Button>
            <h3>文件夹</h3>
            {orderedSidebarItems(folders, sidebarOrder?.folders).map((node) => (
              <Menu key={node.id} openOnContext>
                <MenuTrigger disableButtonEnhancement>
                  <Button
                    appearance="subtle"
                    size="small"
                    {...sortable('folders', node.id)}
                    title={node.name}
                    aria-pressed={collection === node.id}
                    icon={<Folder size={16} />}
                    onClick={() => choose(node.id)}
                  >
                    {node.name}
                  </Button>
                </MenuTrigger>
                <MenuPopover className="component-popup">
                  <MenuList>
                    <MenuItem onClick={() => openFolder(node.id)}>打开文件所在位置</MenuItem>
                    <MenuItem onClick={() => setAction({ kind: 'folder', ...node })}>
                      从曲库移除文件夹
                    </MenuItem>
                  </MenuList>
                </MenuPopover>
              </Menu>
            ))}
          </>
        ) : (
          <>
            <Button
              appearance="subtle"
              aria-pressed={collection === 'favorites'}
              size="small"
              icon={<Heart size={16} />}
              onClick={() => choose('favorites')}
            >
              我的收藏
            </Button>
            <div className="playlist-heading">
              <h3>我的歌单</h3>
              {importer.trigger}
              <Button
                appearance="subtle"
                size="small"
                icon={<Plus size={16} />}
                aria-label="新建歌单"
                title="新建歌单"
                onClick={() => {
                  setName('')
                  setInitialMembers([])
                  setMemberQuery('')
                  setMemberLimit(100)
                  setCreating(true)
                }}
              />
            </div>
            {importer.error && <small role="alert">{importer.error}</small>}
            {orderedSidebarItems(playlists, sidebarOrder?.playlists).map((list) => {
              const trigger = (
                <Button
                  key={list.id}
                  {...sortable('playlists', list.id)}
                  appearance="subtle"
                  size="small"
                  aria-pressed={collection === list.id}
                  icon={<ListMusic size={16} />}
                  onClick={() => choose(list.id)}
                >
                  {list.name}
                </Button>
              )
              return (
                <Menu key={list.id} openOnContext>
                  <MenuTrigger disableButtonEnhancement>{trigger}</MenuTrigger>
                  <MenuPopover className="component-popup">
                    <MenuList>
                      {!list.system && (
                        <>
                          <MenuItem
                            onClick={() => {
                              setEditName(list.name)
                              setAction({ kind: 'rename', ...list })
                            }}
                          >
                            重命名歌单
                          </MenuItem>
                          <MenuItem onClick={() => setAction({ kind: 'deleteList', ...list })}>
                            删除歌单
                          </MenuItem>
                        </>
                      )}
                      <MenuItem onClick={() => void exportList(list.id)}>导出为 M3U8</MenuItem>
                    </MenuList>
                  </MenuPopover>
                </Menu>
              )
            })}
          </>
        )}
      </aside>
      {collection === 'recent' ? (
        <RecentHistory tracks={tracks} play={play} />
      ) : collection === 'infrequent' ? (
        <InfrequentTracks
          rows={rows.filter((row): row is LocalTrack => row.origin !== 'online')}
          days={days}
          changeDays={changeDays}
          active={active}
          playing={playing}
          play={play}
          remove={remove}
        />
      ) : (
        <section className="local-library" aria-label="本地歌曲库">
          {dragError && <small role="alert">{dragError}</small>}
          {lyricResult && <small role="status">{lyricResult}</small>}
          {collection === 'all' && (
            <fieldset className="library-view-switch" aria-label="曲库视图">
              {(['歌曲', '专辑'] as const).map((name) => (
                <Button
                  key={name}
                  size="small"
                  appearance="subtle"
                  aria-pressed={name === (albumView ? '专辑' : '歌曲')}
                  onClick={() => {
                    if (name === '专辑') {
                      missing.clear()
                      setSelection(null)
                    }
                    setAlbumView(name === '专辑')
                  }}
                >
                  {name}
                </Button>
              ))}
            </fieldset>
          )}
          {showAlbums ? (
            <AlbumBrowser
              releaseActions={releaseActions}
              revision={albumRevision}
              tracks={tracks}
              active={active}
              play={playAlbum}
              queueNext={queueAlbumNext}
            />
          ) : (
            <>
              <div className="library-title" data-all-tracks={collection === 'all'}>
                {playlistPage && (
                  <PlaylistCover
                    key={`artwork-${collection}`}
                    id={collection}
                    latest={
                      currentPlaylist?.additions.at(-1)?.[0] ??
                      (collection === 'favorites'
                        ? members.reduce<LocalTrack | undefined>(
                            (last, t) =>
                              t.origin !== 'online' &&
                              (!last || (t.favoritedAt ?? 0) > (last.favoritedAt ?? 0))
                                ? t
                                : last,
                            undefined,
                          )?.id
                        : undefined)
                    }
                    revision={albumRevision}
                    heading={collectionHeading}
                    playAll={
                      <>
                        <Button
                          size="small"
                          appearance="primary"
                          icon={<Play size={15} />}
                          disabled={!playableMembers.length}
                          onClick={() => playAlbum(playableMembers[0], playableMembers, true)}
                        >
                          播放全部
                        </Button>
                        {(collection === 'favorites' || !currentPlaylist?.system) && (
                          <PlaylistDownload
                            key={collection}
                            collection={collection}
                            members={members}
                            refresh={refreshDownloads}
                          />
                        )}
                      </>
                    }
                  />
                )}
                {!playlistPage && collectionHeading}
                {!playlistPage && collection === 'all' && (
                  <fieldset className="library-import-actions" aria-label="导入音乐">
                    <Button
                      size="small"
                      disabled={job?.running}
                      onClick={() => importLocal('files')}
                    >
                      添加文件
                    </Button>
                    <Button
                      size="small"
                      disabled={job?.running}
                      onClick={() => importLocal('folder')}
                    >
                      添加文件夹
                    </Button>
                    {importer.trigger}
                    {importer.error && <small role="alert">{importer.error}</small>}
                  </fieldset>
                )}
                {playlistPage && (
                  <TimedPlaylist
                    key={collection}
                    members={members}
                    tracks={tracks}
                    play={playAlbum}
                  />
                )}
                {collection === 'all' && (
                  <Button
                    size="small"
                    appearance={recentImports ? 'primary' : 'secondary'}
                    aria-pressed={recentImports}
                    onClick={() => setRecentImports(!recentImports)}
                  >
                    最近入库
                  </Button>
                )}
                {collection === 'all' && (
                  <>
                    <Button
                      size="small"
                      disabled={batchBusy}
                      appearance={missing.ids ? 'primary' : 'secondary'}
                      aria-pressed={!!missing.ids}
                      title="仅检查可用本地歌曲的同名 LRC 文件"
                      onClick={() => {
                        setSelection(null)
                        setLyricResult('')
                        setLimit(100)
                        if (missing.ids || missing.checking) missing.clear()
                        else
                          void missing.scan(
                            members
                              .filter((row) => row.origin !== 'online' && row.available)
                              .map((row) => row.id),
                          )
                      }}
                    >
                      {missing.checking ? '取消检查' : '缺失歌词'}
                    </Button>
                    {missing.ids && !selection && (
                      <Button
                        size="small"
                        disabled={batchBusy || !rows.length}
                        onClick={() => void repairLyrics(rows.map((row) => row.id))}
                      >
                        仅补缺失歌词（{rows.length}）
                      </Button>
                    )}
                  </>
                )}
                {currentPlaylist && (
                  <PlaylistSortMenu playlist={currentPlaylist} setPlaylistSort={setPlaylistSort} />
                )}
                <Button
                  size="small"
                  disabled={batchBusy || (!selection && !rows.length)}
                  aria-pressed={!!selection}
                  onClick={() => {
                    setDownloads([])
                    setSelection(selection ? null : new Set())
                  }}
                >
                  {selection ? '退出多选' : '多选'}
                </Button>
              </div>
              <form
                onSubmit={(event) => {
                  event.preventDefault()
                  void librarySearch.submit(collection)
                }}
                className="library-search"
                onKeyDownCapture={guardSearchEnter}
              >
                <Input
                  aria-label="搜索本地歌曲"
                  type="search"
                  placeholder={
                    librarySearch.enabled ? '描述想听的音乐，按回车搜索' : '搜索歌名、艺人或专辑'
                  }
                  maxLength={librarySearch.enabled ? 500 : undefined}
                  contentAfter={
                    <>
                      {librarySearch.enabled && (
                        <Button
                          type="submit"
                          size="small"
                          appearance="subtle"
                          aria-label="提交 AI 搜索"
                          title="提交 AI 搜索"
                          icon={<ArrowRight size={16} />}
                          disabled={!search.trim() || librarySearch.pending}
                        />
                      )}
                      <Button
                        type="button"
                        size="small"
                        appearance={librarySearch.enabled ? 'primary' : 'subtle'}
                        aria-label="AI 搜索"
                        title="AI 搜索"
                        aria-pressed={librarySearch.enabled}
                        icon={<Sparkles size={16} />}
                        onClick={() => {
                          if (selection) setSelection(new Set())
                          librarySearch.toggle()
                        }}
                      />
                    </>
                  }
                  contentBefore={<Search size={16} />}
                  value={search}
                  onKeyDown={(e) => {
                    if (
                      keyboardResults &&
                      rows.length &&
                      e.key === 'ArrowDown' &&
                      !e.altKey &&
                      !e.ctrlKey &&
                      !e.shiftKey &&
                      !e.metaKey &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.preventDefault()
                      focusResult(0)
                    }
                  }}
                  onChange={(_, v) => {
                    if (selection) setSelection(new Set())
                    setSearch(v.value)
                  }}
                />
              </form>
              {missing.checking && <small role="status">正在检查本地歌词…</small>}
              {missing.error && <small role="alert">{missing.error}</small>}
              {librarySearch.error && (
                <small role="alert">{feedback.error(librarySearch.error)}</small>
              )}
              {librarySearch.enabled && (librarySearch.pending || librarySearch.ids) && (
                <small role="status">
                  {librarySearch.pending ? '正在搜索…' : 'AI 找到 ' + rows.length + ' 首'}
                </small>
              )}
              {selection && (
                <section className="library-import" aria-label="批量管理歌曲">
                  <Checkbox
                    label="全选当前列表"
                    disabled={batchBusy || !rows.length}
                    checked={
                      selectedIds.length === 0
                        ? false
                        : selectedIds.length === rows.length || 'mixed'
                    }
                    onChange={() =>
                      setSelection(
                        new Set(selectedIds.length === rows.length ? [] : rows.map((t) => t.id)),
                      )
                    }
                  />
                  <small role="status">已选 {selectedIds.length} 首</small>
                  <Button
                    size="small"
                    disabled={batchBusy || !selectedIds.length}
                    onClick={() => void repairLyrics(selectedIds)}
                  >
                    {missing.ids ? '仅补缺失歌词（' + selectedIds.length + '）' : '仅补歌词'}
                  </Button>
                  {!!downloads.length && (
                    <small role="status">
                      {feedback.text('已下载 ', 'Downloaded ')}
                      {downloads.filter((r) => r.status === 'saved').length}
                      {feedback.text(' 首 · 已跳过 ', ' · Skipped ')}
                      {downloads.filter((r) => r.status === 'skipped').length}
                      {feedback.text(' 首 · 失败 ', ' · Failed ')}
                      {downloads.filter((r) => r.status === 'failed').length}
                      {feedback.text(' 首', '')}
                    </small>
                  )}
                  <Menu>
                    <MenuTrigger disableButtonEnhancement>
                      <Button
                        size="small"
                        disabled={batchBusy || !selectedIds.length}
                        icon={<ListPlus size={15} />}
                      >
                        加入歌单
                      </Button>
                    </MenuTrigger>
                    <MenuPopover className="component-popup">
                      <MenuList>
                        {userPlaylists.length ? (
                          userPlaylists.map((list) => (
                            <MenuItem
                              key={list.id}
                              onClick={() => void batchMembership(list.id, true)}
                            >
                              {list.name}
                            </MenuItem>
                          ))
                        ) : (
                          <MenuItem disabled>请先在「歌单」中新建歌单</MenuItem>
                        )}
                      </MenuList>
                    </MenuPopover>
                  </Menu>
                  <Button
                    size="small"
                    disabled={
                      batchBusy ||
                      !selectedIds.length ||
                      rows.some((r) => r.origin === 'online' && selection?.has(r.id))
                    }
                    icon={<Heart size={15} />}
                    onClick={() => void batchFavorite()}
                  >
                    加入收藏
                  </Button>
                  {rows.some((r) => r.origin === 'online') && (
                    <Button
                      size="small"
                      disabled={batchBusy || !downloadable}
                      onClick={() => void download()}
                    >
                      下载所选
                    </Button>
                  )}
                  {currentFolder && (
                    <Button
                      size="small"
                      disabled={batchBusy || !selectedIds.length}
                      icon={<Trash2 size={15} />}
                      onClick={() =>
                        setAction({
                          kind: 'batch',
                          id: collection,
                          ids: selectedIds,
                          name: '所选 ' + selectedIds.length + ' 首歌曲',
                        })
                      }
                    >
                      移除所选歌曲
                    </Button>
                  )}
                  {playlists.some((list) => list.id === collection) && (
                    <Button
                      size="small"
                      disabled={batchBusy || !selectedIds.length}
                      onClick={() => void batchMembership(collection, false)}
                    >
                      从当前歌单移除
                    </Button>
                  )}
                  {favoriteResult?.selection === selection && (
                    <small role="status">{favoriteResult.text}</small>
                  )}
                </section>
              )}
              {job?.started && (
                <div className="library-job" role="status">
                  <span>
                    {job.running
                      ? feedback.text('正在导入', 'Importing')
                      : job.cancelled
                        ? feedback.text('导入已取消', 'Import cancelled')
                        : feedback.text('导入完成', 'Import complete')}
                    {feedback.text(' · 新增 ', ' · Added ')}
                    {job.added}
                    {feedback.text(' · 跳过 ', ' · Skipped ')}
                    {job.duplicates}
                    {feedback.text(' · 失败 ', ' · Failed ')}
                    {job.failed}
                  </span>
                  {job.running && (
                    <Button size="small" appearance="subtle" onClick={cancel}>
                      取消导入
                    </Button>
                  )}
                </div>
              )}
              {rows.length ? (
                <>
                  <div className="library-columns" aria-hidden="true">
                    <span>歌曲 / 艺人</span>
                    <span>专辑</span>
                    <span>时长</span>
                  </div>
                  <ul ref={resultList}>
                    {rows.slice(0, limit).map((t, index) => (
                      <TrackMenu
                        key={t.id}
                        localId={t.origin === 'online' && !t.localCopy ? null : t.id}
                        moveIds={selectedIds}
                        repairLyrics={
                          t.origin !== 'online' ? () => void repairLyrics([t.id]) : undefined
                        }
                        play={t.available ? () => playRow(t.id) : undefined}
                        lists={userPlaylists}
                        addTo={(id) => void membership(id, t.id, true)}
                        download={
                          t.origin === 'online' && !t.localCopy
                            ? () => void download([t.id])
                            : undefined
                        }
                        queueable={!!t.available}
                        queueShortcut={keyboardResults}
                        onQueue={(next) => onQueue(t.id, next)}
                        onDismiss={
                          collection === 'system-recommendations' ? () => dismiss(t.id) : undefined
                        }
                        dismissed={t.origin !== 'online' && t.notInterested}
                      >
                        <li
                          {...(currentPlaylist?.sort === 'custom' && !selection
                            ? sortableTrack(collection, t.id)
                            : {})}
                          {...songRow(() => {
                            if (t.available) playRow(t.id)
                          }, !selection)}
                          data-active={active === t.id}
                          className="library-row"
                          tabIndex={keyboardResults ? 0 : -1}
                          onKeyDown={(e) => {
                            if (
                              selection ||
                              e.target !== e.currentTarget ||
                              e.altKey ||
                              e.ctrlKey ||
                              e.metaKey ||
                              e.nativeEvent.isComposing
                            )
                              return
                            if (!e.shiftKey && e.key === 'Enter') {
                              e.preventDefault()
                              if (!e.repeat && t.available) playRow(t.id)
                              return
                            }
                            if (!keyboardResults) return
                            if (!e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                              e.preventDefault()
                              focusResult(index + (e.key === 'ArrowDown' ? 1 : -1))
                            } else if (e.key === 'Enter' && e.shiftKey) {
                              e.preventDefault()
                              if (!e.repeat && t.available) onQueue(t.id, false)
                            }
                          }}
                        >
                          {selection ? (
                            <Checkbox
                              aria-label={'选择' + t.title}
                              checked={selection.has(t.id)}
                              disabled={batchBusy}
                              onChange={(_, data) =>
                                setSelection((current) => {
                                  if (!current) return current
                                  const next = new Set(current)
                                  if (data.checked) next.add(t.id)
                                  else next.delete(t.id)
                                  return next
                                })
                              }
                            />
                          ) : (
                            <Button
                              size="small"
                              appearance="subtle"
                              disabled={!t.available}
                              aria-label={(active === t.id && playing ? '暂停' : '播放') + t.title}
                              icon={
                                active === t.id && playing ? (
                                  <Pause size={15} />
                                ) : (
                                  <Play size={15} />
                                )
                              }
                              onClick={() => play(t.id)}
                            />
                          )}
                          <div className="library-name">
                            <div className="library-track-title">
                              <strong title={t.title}>{t.title}</strong>
                              <small className="library-track-location">
                                {t.origin === 'online' && !t.localCopy
                                  ? '在线'
                                  : t.available
                                    ? '本地'
                                    : '缺失'}
                              </small>
                            </div>
                            {t.artist.trim() && !selection ? (
                              <ArtistLinks song={t} open={openCatalog} />
                            ) : (
                              <small title={t.artist}>{t.artist}</small>
                            )}
                            {downloads.some((d) => d.id === t.id && d.status === 'saved') && (
                              <small role="status">已下载并入库</small>
                            )}
                            {failedDownloads.has(t.id) && (
                              <small title={feedback.error(failedDownloads.get(t.id))}>
                                {feedback.text('下载失败', 'Download failed')} ·{' '}
                                {feedback.error(failedDownloads.get(t.id))}
                              </small>
                            )}
                            {!t.available && <small>文件不可用</small>}
                          </div>
                          <span className="library-album" title={t.album}>
                            {knownAlbum(t.album) && !selection ? (
                              <button
                                type="button"
                                className="catalog-text-link"
                                data-song-credit=""
                                onClick={(e) =>
                                  creditClick(e, () =>
                                    openCatalog({
                                      kind: 'album',
                                      name: t.album,
                                      artist: albumArtist(t),
                                    }),
                                  )
                                }
                              >
                                {t.album}
                              </button>
                            ) : (
                              t.album || '—'
                            )}
                          </span>
                          <small className="library-time">
                            {t.origin === 'online' && !t.duration ? '—' : formatTime(t.duration)}
                          </small>
                          <div className="track-actions">
                            {t.available && (t.origin !== 'online' || t.localCopy) ? (
                              <span
                                data-audio-drag=""
                                draggable
                                role="img"
                                aria-label={'拖出音频文件' + t.title}
                                title="拖出音频文件到其他应用"
                                onDragStart={(event) => {
                                  event.preventDefault()
                                  event.stopPropagation()
                                  const source = selection?.has(t.id)
                                    ? rows.filter((row) => selection.has(row.id))
                                    : [t]
                                  const ids = source.flatMap((row) => {
                                    if (!row.available) return []
                                    return row.origin === 'online'
                                      ? row.localCopy
                                        ? [row.localCopy]
                                        : []
                                      : [row.id]
                                  })
                                  setDragError('')
                                  void window.music
                                    .dragLocalFiles(ids)
                                    .catch((e) =>
                                      setDragError(
                                        String(e).split('Error: ').at(-1) || '无法拖出文件',
                                      ),
                                    )
                                }}
                              >
                                <FileOutput size={14} />
                              </span>
                            ) : null}
                            {!selection && (
                              <>
                                {t.origin === 'online' && !t.localCopy && (
                                  <Button
                                    size="small"
                                    appearance="subtle"
                                    icon={<Download size={16} />}
                                    aria-label={'下载' + t.title}
                                    title="下载"
                                    disabled={batchBusy}
                                    onClick={() => void download([t.id])}
                                  />
                                )}
                                <Popover>
                                  <PopoverTrigger disableButtonEnhancement>
                                    <Button
                                      size="small"
                                      appearance="subtle"
                                      aria-label={'管理歌单' + t.title}
                                      title="加入或移出歌单"
                                      icon={<ListPlus size={16} />}
                                    />
                                  </PopoverTrigger>
                                  <PopoverSurface className="component-popup playlist-options">
                                    {t.origin !== 'online' && (
                                      <Checkbox
                                        label="我的收藏"
                                        checked={!!t.favorite}
                                        onChange={(_, d) => void favorite(t.id, d.checked === true)}
                                      />
                                    )}
                                    <strong>我的歌单</strong>
                                    {playlists.some((p) => !p.system) ? (
                                      playlists
                                        .filter((p) => !p.system)
                                        .map((list) => (
                                          <Checkbox
                                            key={list.id}
                                            label={list.name}
                                            checked={list.tracks.includes(t.id)}
                                            onChange={(_, v) =>
                                              void membership(list.id, t.id, v.checked === true)
                                            }
                                          />
                                        ))
                                    ) : (
                                      <small>在「歌单」中点「＋」新建歌单。</small>
                                    )}
                                  </PopoverSurface>
                                </Popover>
                                {!t.available && (
                                  <Button
                                    size="small"
                                    appearance="subtle"
                                    title="重新定位"
                                    aria-label={'重新定位' + t.title}
                                    icon={<FolderSearch size={16} />}
                                    onClick={() => relocate(t.id)}
                                  />
                                )}
                                {t.origin === 'online' ? (
                                  <Button
                                    size="small"
                                    appearance="subtle"
                                    title="从歌单移除"
                                    aria-label={'从歌单移除' + t.title}
                                    icon={<Trash2 size={15} />}
                                    onClick={() => void membership(collection, t.id, false)}
                                  />
                                ) : (
                                  <Button
                                    size="small"
                                    appearance="subtle"
                                    title="从曲库移除"
                                    aria-label={'从曲库移除' + t.title}
                                    icon={<Trash2 size={15} />}
                                    onClick={() =>
                                      setAction({ kind: 'song', id: t.id, name: t.title })
                                    }
                                  />
                                )}
                              </>
                            )}
                          </div>
                        </li>
                      </TrackMenu>
                    ))}
                    {rows.length > limit && <li ref={sentinel} aria-hidden="true" />}
                  </ul>
                </>
              ) : (
                <div className="music-empty library-empty">
                  <Music2 size={28} />
                  <h2>
                    {missing.ids
                      ? '当前列表没有缺失歌词的歌曲'
                      : total
                        ? '没有匹配的歌曲'
                        : collection === 'all'
                          ? '曲库还是空的'
                          : '这里还没有歌曲'}
                  </h2>
                  <p>
                    {missing.ids
                      ? '仅检查本地可用歌曲。已有同名 LRC 文件会保留。'
                      : total
                        ? librarySearch.enabled
                          ? '试试其他场景或听感。'
                          : '试试其他歌名、艺人或专辑。'
                        : collection === 'all'
                          ? '选择音乐文件或文件夹，歌曲会保留在原位置。'
                          : '在歌曲右侧打开「管理歌单」添加歌曲。'}
                  </p>
                </div>
              )}
            </>
          )}
        </section>
      )}
      {importer.preview && (
        <PlaylistImportDialog
          preview={importer.preview}
          tracks={tracks}
          create={create}
          close={importer.close}
          error={error}
        />
      )}
      {creating && (
        <Dialog
          open
          onOpenChange={(_, v) => {
            if (!v.open && !saving.current) setCreating(false)
          }}
        >
          <DialogSurface className="component-popup library-action-dialog">
            <form
              onKeyDownCapture={guardSearchEnter}
              onSubmit={async (e) => {
                e.preventDefault()
                if (!name.trim() || saving.current) return
                saving.current = true
                setSubmitting(true)
                try {
                  if (await create(name, initialMembers)) {
                    setCreating(false)
                    setSelection(null)
                    setSidebar(false)
                  }
                } finally {
                  saving.current = false
                  setSubmitting(false)
                }
              }}
            >
              <DialogBody>
                <DialogTitle>新建歌单</DialogTitle>
                <DialogContent className="new-playlist-content">
                  <Input
                    aria-label="歌单名称"
                    placeholder="歌单名称"
                    maxLength={80}
                    value={name}
                    onChange={(_, v) => setName(v.value)}
                  />
                  <details>
                    <summary>
                      添加本地歌曲（可选）
                      {initialMembers.length ? ' · 已选 ' + initialMembers.length + ' 首' : ''}
                    </summary>
                    <Input
                      aria-label="筛选本地歌曲"
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.preventDefault()
                      }}
                      placeholder="搜索歌名、艺人或专辑"
                      value={memberQuery}
                      onChange={(_, v) => {
                        setMemberQuery(v.value)
                        setMemberLimit(100)
                      }}
                    />
                    <div className="new-playlist-members">
                      {candidates.slice(0, memberLimit).map((t) => (
                        <Checkbox
                          key={t.id}
                          disabled={submitting}
                          checked={initialSelection.has(t.id)}
                          label={[t.title, t.artist].filter(Boolean).join(' · ')}
                          onChange={(_, v) =>
                            setInitialMembers((prev) =>
                              v.checked ? [...prev, t.id] : prev.filter((id) => id !== t.id),
                            )
                          }
                        />
                      ))}
                      {!candidates.length && (
                        <small>{memberQuery ? '没有匹配歌曲' : '曲库还没有本地歌曲'}</small>
                      )}
                      {candidates.length > memberLimit && (
                        <Button size="small" onClick={() => setMemberLimit((n) => n + 100)}>
                          显示更多
                        </Button>
                      )}
                    </div>
                  </details>
                  {error && <p role="alert">{feedback.error(error)}</p>}
                </DialogContent>
                <DialogActions>
                  <Button disabled={submitting} onClick={() => setCreating(false)}>
                    取消
                  </Button>
                  <Button appearance="primary" type="submit" disabled={!name.trim() || submitting}>
                    创建
                  </Button>
                </DialogActions>
              </DialogBody>
            </form>
          </DialogSurface>
        </Dialog>
      )}
      {action && (
        <Dialog
          open
          onOpenChange={(_, next) => {
            if (!next.open && !saving.current) setAction(undefined)
          }}
        >
          <DialogSurface className="component-popup library-action-dialog">
            <DialogBody>
              <DialogTitle>
                {
                  {
                    song: '移除歌曲',
                    batch: '移除所选歌曲',
                    rename: '重命名歌单',
                    deleteList: '删除歌单',
                    folder: '移除文件夹',
                  }[action.kind]
                }
              </DialogTitle>
              <DialogContent>
                {action.kind === 'rename' ? (
                  <Input
                    aria-label="新歌单名称"
                    maxLength={80}
                    value={editName}
                    onChange={(_, v) => setEditName(v.value)}
                  />
                ) : action.kind === 'song' || action.kind === 'batch' ? (
                  <>
                    从 FitBay 移除「
                    {remainingIds ? `所选 ${remainingIds.length} 首歌曲` : action.name}
                    」会同步移除其歌单引用，原文件保留。
                  </>
                ) : action.kind === 'folder' ? (
                  <>
                    移除「{action.name}
                    」内歌曲的曲库索引。原文件保留，已加入歌单的歌曲仍可从歌单播放。
                  </>
                ) : (
                  <>删除「{action.name}」及其歌单内的引用。曲库和音乐文件保留。</>
                )}
                {failedAction === action && error && <p role="alert">{feedback.error(error)}</p>}
              </DialogContent>
              <DialogActions fluid>
                {action.kind === 'song' || action.kind === 'batch' ? (
                  <>
                    <Button
                      appearance="primary"
                      disabled={submitting}
                      onClick={() => void confirm(() => remove(remainingIds ?? action.id, false))}
                    >
                      仅从 FitBay 移除
                    </Button>
                    {playlists.some((list) => list.id === collection) && (
                      <Button
                        disabled={submitting}
                        onClick={() => void confirm(() => membership(collection, action.id, false))}
                      >
                        仅从当前歌单移除
                      </Button>
                    )}
                    <Button
                      disabled={submitting}
                      onClick={() => void confirm(() => remove(remainingIds ?? action.id, true))}
                    >
                      移至系统回收站
                    </Button>
                  </>
                ) : action.kind === 'rename' ? (
                  <Button
                    appearance="primary"
                    disabled={submitting || !editName.trim()}
                    onClick={() => void confirm(() => renameList(action.id, editName))}
                  >
                    保存名称
                  </Button>
                ) : (
                  <Button
                    appearance="primary"
                    disabled={submitting}
                    onClick={() =>
                      void confirm(() =>
                        action.kind === 'folder' ? removeFolder(action.id) : deleteList(action.id),
                      )
                    }
                  >
                    {action.kind === 'folder' ? '确认移除文件夹' : '确认删除歌单'}
                  </Button>
                )}
                <Button disabled={submitting} onClick={() => setAction(undefined)}>
                  取消
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </div>
  )
  return (
    <>
      {library}
      {locations.map((location, i) => (
        <div
          key={JSON.stringify([location.kind, location.name, location.artist, location.group?.id])}
          hidden={i < locations.length - 1}
        >
          <LibraryCatalogPage
            location={location}
            local={tracks}
            songs={onlineSongs}
            play={(id, ids) => playAlbum(id, ids)}
            actions={releaseActions}
            back={catalogBack}
            open={openCatalog}
          />
        </div>
      ))}
    </>
  )
}
