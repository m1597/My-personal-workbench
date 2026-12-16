import { songRow, setSongDoubleClickTime, cancelCredit } from './songRow'
import { recordShortcut, shortcutInput } from './recordShortcut'
import { useMissingLyrics } from './useMissingLyrics'
import { useLibrarySearch } from './useLibrarySearch'
import { useOutputDevice } from './PlayerOptionsPane'
import { playlistRows, type PlaylistSorting } from './PlaylistSortMenu'
import { filterLocalSongs } from './localSearch'
import { MoveTrackContext, RevealTrackContext, TrackMenu } from './TrackMenu'
import { Cover, type Album } from './AlbumBrowser'
import { NowPlaying, type LyricLine } from './NowPlaying'
import { MusicGuide } from './MusicGuide'
import { LanShare, type LanAPI } from './LanShare'
import { observeListening } from './listening'
import { listeningCues } from './listeningClips'
import { QuickListenControls } from './QuickListenControls'
import type { SourceInventory } from './MusicSourcesSettings'
import {
  MusicSettings,
  isSettingsCategory,
  type MusicPreferences,
  type SettingsCategory,
  type TransportAction,
  type TasteStatus,
} from './MusicSettings'
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button, Checkbox, Slider, Tab, TabList } from '@fluentui/react-components'
import { SettingsGear } from '../../src/renderer/src/app/ComponentSettings'
import { ComponentTheme, configureBackdrop } from '../../src/renderer/src/app/ComponentTheme'
import {
  AudioLines,
  Heart,
  Disc3,
  PanelBottomClose,
  PanelTopOpen,
  PanelTopClose,
  Play,
  Pause,
  SkipForward,
  SkipBack,
  Shuffle,
  Repeat1,
  ListOrdered,
  FolderPlus,
  Square,
  ListMusic,
} from 'lucide-react'
import {
  type Playlist,
  LibraryPane,
  formatTime,
  type LocalTrack,
  type OnlineTrack,
  type PlaylistTrack,
  type SelectionDownload,
  type ImportJob,
} from './LibraryPane'
import { SongCredits, SongCatalog, songAlbum } from './SongCredits'
import { LibraryCatalogPage, useCatalogNavigation } from './LibraryCatalogPage'
import { RecordingLists, RowPlayback } from './OnlineSongRow'
import { MusicLanguage } from './BackButton'
import { playbackReason, userMessage } from './playbackError'
import { PlaybackQueue } from './PlaybackQueue'
import { DownloadTasks } from './DownloadTasks'
import { VolumeControls } from './VolumeControls'
import './style.css'
import './discovery-layout.css'
const legacySummaries: Record<string, string> = {
  denied: '当前来源明确禁止保存这首歌',
  preview: '当前来源仅提供试听',
  unknown: '当前来源未声明是否允许保存这首歌',
  mixed: '各来源的结果不同，本次未能保存',
  missing: '当前来源没有找到匹配的录音版本',
  quality: '当前来源没有可下载的完整音质',
  unusable: '当前来源没有返回可保存的完整音频',
  source: '请先在设置中导入音乐源',
  'source-request': '音乐源暂未返回可用结果，可稍后重试',
  storage: '保存文件失败，请检查下载目录和可用空间',
  network: '暂时无法获取平台结果，可稍后重试',
  cancelled: '本次下载已取消',
}
type Batch = {
  id: string
  day: string
  preference: string
  targetCount: number | null
  state: 'running' | 'awaiting' | 'partial' | 'completed' | 'cancelled' | 'blocked' | null
  message: string | null
  details: string | null
  candidateCount: number
  retryableCount: number
}
type Track = {
  id: string
  artist: string
  title: string
  album: string
  version: string
}
type Item = {
  id: string
  batch: string
  title: string
  artist: string
  recordingAlbum?: string
  reason: string
  track: string
  status: string
  daily: string | null
  localId: string | null
  localAvailable: number | null
  diagnosis: string
  notInterested: boolean
  attemptSources: string
  downloadSummary: string
  downloadError: string
  audioDuration: number | null
  online: boolean
  checked: number
  candidates: Track[]
}
import { ArtistReleases, type ReleaseAPI } from './ReleaseCatalog'
import { RecommendationComposer, StopRecommendation } from './RecommendationComposer'
import type { ModelInfo } from './ModelSettings'
import { DiscoveryNavigation, DiscoveryView } from './DiscoveryNavigation'
import { PublicPlaylists } from './PublicPlaylists'
import { useReferencePreview, type ReferenceSelection } from './RecommendationReferences'
import { DownloadPane, CandidatePane } from './LxPanel'
import type { LibraryToolsAPI } from './LibraryTools'
import type { Versions } from './LxPanel'
type State = {
  tasteExclusions: { kind: 'folder' | 'playlist'; id: string; name: string }[]
  prefs: MusicPreferences
  models: ModelInfo
  items: Item[]
  batches: Batch[]
  summary: string[]
  draft: string
  current: string
  position: number
  sidebarOrder: Record<'folders' | 'playlists', string[]>
  playlists: Playlist[]
  localTracks: LocalTrack[]
  onlineTracks: OnlineTrack[]
  albumRevision: number
  referenceRevision: number
  importJob: ImportJob
  queue: string[]
  queueOccurrence: number
  pendingAlbum: string[]
  repeatOne: boolean
  hasLibrary: boolean
}
type Presentation = 'full' | 'bar' | 'background'
type Mode = {
  settingsRequest?: number
  settingsTarget?: string
  language?: 'zh-CN' | 'en'
  mode: string
  presentation: Presentation
}
type PlaybackFailure = {
  message: string
  choices: { key: string; title: string; artist: string; source: string; duration: number }[]
}
declare global {
  interface Window {
    music: MusicFavoriteSortAPI &
      LanAPI &
      LibraryToolsAPI &
      ReleaseAPI & {
        analysisRecording(id: string): Promise<Uint8Array | null>
        albums(): Promise<Album[]>
        albumCover(id: string, edition?: string, group?: string): Promise<string | null>
        trackCover(id: string, edition?: string, group?: string): Promise<string | null>
        publicGenres(p: string): Promise<{ id: string; name: string }[]>
        publicLists(
          p: string,
          tag: string,
          page: number,
          keyword?: string,
        ): Promise<import('./PublicPlaylists').PublicList[]>
        publicListCover(key: string): Promise<string | null>
        publicListSongs(p: string, id: string): Promise<import('./PublicPlaylists').PublicSong[]>
        keepPublicSongs(
          keys: string[],
          operation?: 'play' | 'queue' | 'save',
        ): Promise<{ ids: string[]; skipped: string[] }>
        importPublicList(
          platform: string,
          id: string,
          title: string,
          snapshot?: string[],
        ): Promise<{ playlist: string; added: number; skipped: number }>
        playlistArtwork(id: string): Promise<string | null>
        changePlaylistArtwork(id: string, reset: boolean): Promise<void>
        musicGuide(): Promise<{ seen: boolean; script: string; doubleClickMs: number }>
        copyMcpCommand(): Promise<void>
        setMusicQuality(quality: string): Promise<void>
        setListeningPreference(key: string, value: string): Promise<void>
        answerShortage(batch: string, expand: boolean): Promise<void>
        retryFailedRecommendations(batch: string): Promise<void>
        setPlayerOption(
          key: keyof import('./MusicSettings').PlayerOptions,
          value: string,
        ): Promise<void>
        setMusicOutput(volume: number, muted: boolean): Promise<void>
        setShortcutEnabled(scope: 'app' | 'global', enabled: boolean): Promise<void>
        resetMusicShortcuts(scope: 'app' | 'global' | 'all'): Promise<void>
        setMusicShortcut(
          action: TransportAction,
          key: string,
          scope?: 'app' | 'global',
        ): Promise<void>
        setMusicMediaKeys(enabled: boolean): Promise<void>
        chooseMusicDirectory(kind: 'manual' | 'recommend'): Promise<void>
        searchCollection(scope: string, query: string): Promise<string[]>
        configureModel(id: string, model: string, key: string, forget: boolean): Promise<void>
        onLyricsSaved(listener: () => void): () => void
        onRecordingsSaved(
          listener: (saved: { onlineId: string; localId: string }[]) => void,
        ): () => void
        onLibraryChanged(listener: (removed: string[]) => void): () => void
        onSourcesChanged(listener: () => void): () => void
        setPlaybackRepository(url: string, enabled: boolean): Promise<void>
        choosePlaybackVersion(id: string, key: string): Promise<void>
        lxSources(): Promise<SourceInventory>
        lxRefreshCatalog(): Promise<SourceInventory>
        lxImportSelected(ids: string[]): Promise<{ origin: string; id?: string; error?: string }[]>
        lxSelectSource(id: string): Promise<void>
        lxInfo(): Promise<string>
        lxImport(link?: string): Promise<void>
        lxCancel(scope?: 'import' | 'search'): Promise<void>
        batchRecordings(batch: string): Promise<Versions['items']>
        queueRecordings(
          keys: string[],
          quality?: string,
        ): Promise<{ queued: number; skipped: number; reasons: string[] }>
        missingLyrics(ids: string[]): Promise<string[]>
        repairLyrics(ids: string[]): Promise<{ id: string; status: string }[]>
        retryDownloadTask(id: string): Promise<{ queued: number; skipped: number }>
        downloadTasks(): Promise<
          {
            id: string
            title: string
            status: string
            detail: string
            collection?: string
            failedIds?: string[]
            lyrics?: { id: string; line: string }[]
          }[]
        >
        cancelDownloadTask(id: string): Promise<void>
        searchHistory(
          action?: 'list' | 'add' | 'remove' | 'clear',
          keyword?: string,
        ): Promise<string[]>
        searchCover(key: string): Promise<string | null>
        lxSearch(
          query: string | { title: string; artist: string },
          platform?: string,
        ): Promise<Versions>
        lxPreview(id: string, key: string, quality: string): Promise<string>
        lxDownload(key: string, quality: string): Promise<string>
        lxDownload(
          key: string,
          quality: string,
          detailed: true,
          requestId?: string,
        ): Promise<'' | { file: string; sources: string[]; lyric?: string; localId?: string }>
        moveSidebarItem(
          group: 'folders' | 'playlists',
          id: string,
          target: string,
          after: boolean,
        ): Promise<void>
        createPlaylist(name: string, tracks?: string[]): Promise<string>
        setPlaylistSort: PlaylistSorting['setPlaylistSort']
        movePlaylistTrack: PlaylistSorting['movePlaylistTrack']
        setMembership(
          playlist: string,
          track: string | string[],
          added: boolean,
        ): Promise<MembershipRemoval | { added: number; skipped: number } | null>
        undoMembership(token: string): Promise<void>
        exportPlaylist(id: string): Promise<boolean>
        importLocal(mode: 'folder' | 'files'): Promise<void>
        cancelImport(): Promise<void>
        refreshLocal(): Promise<void>
        lyrics(id: string, translations?: boolean): Promise<LyricLine[]>
        lyricTiming(id: string, step?: 'earlier' | 'later' | 'reset'): Promise<number>
        showLyrics(on: boolean): Promise<void>
        unlockLyrics(): Promise<void>
        onLyricLocked(listener: (locked: boolean) => void): () => void
        lyricLine(groups: { id: string; original: string; translation?: string }[]): Promise<void>
        removeLocal(id: string | string[]): Promise<void>
        trashLocal(id: string | string[]): Promise<boolean>
        revealTrack(id: string): Promise<void>
        dragLocalFiles(ids: string[]): Promise<void>
        openFolder(id: string): Promise<void>
        removeFolder(id: string): Promise<string[]>
        renamePlaylist(id: string, name: string): Promise<void>
        deletePlaylist(id: string): Promise<void>
        moveLocalTracks(
          ids: string[],
        ): Promise<{ moved: number; skipped: number; failed: number; reason: string } | null>
        relocateLocal(id: string): Promise<void>
        mediaFailed(id: string, url: string): Promise<undefined | PlaybackFailure>
        localSource(id: string, scope?: string): Promise<string>
        rememberOnline(key: string, quality?: string): Promise<string>
        queuePlaylistDownload(
          ids: string[],
          collection: string,
        ): Promise<{ queued: number; skipped: number; taskId?: string }>
        downloadSelection(ids: string[]): Promise<SelectionDownload[]>
        dismissRecommendation(id: string): Promise<void>
        setRepeatOne(enabled: boolean): Promise<void>
        setQueue(ids: string[], occurrence?: number, pendingAlbum?: string[]): Promise<void>
        playQueue(
          id: string,
          ids: string[],
          position: number,
          occurrence?: number,
          pendingAlbum?: string[],
        ): Promise<void>
        state(): Promise<State>
        draft(s: string): Promise<void>
        getRecommendationReferences(
          selection?: import('./RecommendationReferences').ReferenceSelection,
        ): Promise<import('./RecommendationReferences').ReferencePreview>
        getTasteStatus(): Promise<TasteStatus>
        setTasteExcluded(kind: 'folder' | 'playlist', id: string, excluded: boolean): Promise<void>
        setTasteConsent(value: boolean): Promise<TasteStatus>
        prepareRecommendation(id: string, key?: string): Promise<void>
        recommendationChoices(id: string): Promise<Versions['items']>
        generate(
          s: string,
          mode?: 'auto' | 'style' | 'artist',
          similar?: boolean,
          targetCount?: number,
          requestWeight?: number,
          selection?: import('./RecommendationReferences').ReferenceSelection,
        ): Promise<string | null>
        stopGeneration(): Promise<void>
        match(id: string): Promise<void>
        choose(id: string, track: string): Promise<void>
        retry(id: string): Promise<void>
        cancel(id: string): Promise<void>
        cancelBatch(batch: string): Promise<void>
        bytes(id: string): Promise<Uint8Array<ArrayBuffer>>
        progress(id: string, time: number, duration: number): Promise<void>
        heardLocal(url: string): Promise<void>
        release(url?: string): Promise<void>
        clean(): Promise<void>
        checked(id: string, on: boolean): Promise<void>
        keep(batch: string): Promise<void>
      }
    musicWindow: {
      thumbnailState(state: {
        paused: boolean
        previous: boolean
        toggle: boolean
        next: boolean
      }): void
      onTransport(fn: (action: TransportAction) => void): () => void
      status(): Promise<Mode>
      present(mode: Presentation): Promise<void>
      transfer(action: string): Promise<{ ok: boolean; error?: string }>
      subscribe(fn: (v: Mode) => void): () => void
    }
  }
}
configureBackdrop()
const host = window.music
const playable = (row: Item) => ['已入库', '就绪'].includes(row.status)
function occurrenceIndex(ids: string[], id: string, occurrence = 0) {
  let index = ids.indexOf(id)
  for (let i = 0; i < occurrence && index >= 0; i++) index = ids.indexOf(id, index + 1)
  return index < 0 ? ids.indexOf(id) : index
}
function occurrenceAt(ids: string[], index: number) {
  return ids.slice(0, index).filter((id) => id === ids[index]).length
}
function shuffleQueue(ids: string[], first?: string) {
  const result = [...new Set(ids)].filter((id) => id !== first)
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  if (first && ids.includes(first)) result.unshift(first)
  return result
}
type MembershipRemoval = { token: string; count: number; expires: number }
import { PluginPage, PluginSettings, type PluginRow } from './MusicPlugins'
function Music() {
  const [pluginRows, setPluginRows] = useState<PluginRow[]>([])
  const [selectedPlugin, setSelectedPlugin] = useState('')
  const refreshPlugins = useCallback(async () => {
    setPluginRows(await window.musicPlugins.list())
  }, [])
  useEffect(() => {
    void refreshPlugins().catch((e) => setError(String(e)))
  }, [refreshPlugins])
  const [removal, setRemoval] = useState<MembershipRemoval | null>(null)
  useEffect(() => {
    if (!removal) return
    const timer = window.setTimeout(
      () => setRemoval(null),
      Math.max(0, removal.expires - Date.now()),
    )
    return () => window.clearTimeout(timer)
  }, [removal])
  const [script, setScript] = useState('')
  const [recommendationDraft, setRecommendationDraft] = useState<string>()
  const [discoveryMode, setDiscoveryMode] = useState('download')
  const [publicModes, setPublicModes] = useState<Record<string, boolean>>({})
  const [searchQuery, setSearchQuery] = useState('')
  const [referenceSelection, setReferenceSelection] = useState<ReferenceSelection>()
  const [recommendationCount, setRecommendationCount] = useState('5')
  function editRecommendation(value: string) {
    setRecommendationDraft(value)
    void host.draft(value).catch((e) => setError(String(e)))
  }
  useEffect(() => {
    let alive = true
    void window.music
      .musicGuide()
      .then((info) => {
        if (!alive) return
        setSongDoubleClickTime(info.doubleClickMs)
        setScript(info.script)
      })
      .catch((e) => alive && setError(String(e)))
    return () => {
      alive = false
    }
  }, [])
  const [state, setState] = useState<State>(),
    [paused, setPaused] = useState(true),
    [time, setTime] = useState(0),
    [loadedId, setLoadedId] = useState(''),
    [error, setError] = useState(''),
    [docked, setDocked] = useState(false)
  const [language, setLanguage] = useState<'zh-CN' | 'en'>('zh-CN')
  const [playError, setPlayError] = useState<{ id: string; reason: string; online: boolean }>()
  const requested = useRef({ id: '', seq: 0, src: '' })
  const [onlineFailure, setOnlineFailure] = useState<
    PlaybackFailure & { id: string; ids: string[]; occurrence: number }
  >()
  const playBatch = useRef({ scope: '', ids: [] as string[], occurrence: 0 })
  const [moveSelection, setMoveSelection] = useState<string[] | null>(null)
  const [presentation, setPresentation] = useState<Presentation>('full')
  const [settingsCategory, setSettingsCategory] = useState<SettingsCategory>('library')
  function openSettings(category: SettingsCategory) {
    setSettingsCategory(category)
    setTab('settings')
  }
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [tab, setPage] = useState('library'),
    [libraryCollection, setLibraryCollection] = useState('all'),
    [playlistCollection, setPlaylistCollection] = useState('favorites')
  const setTab = useCallback((page: string) => {
    setSettingsOpen(page === 'settings')
    if (page !== 'settings') setPage(page)
  }, [])
  const catalog = useCatalogNavigation(tab)
  const [libraryVisit, resetLibrary] = useState(0)
  const [online, setOnline] = useState<{
    row: Item
    result: Versions
    queueIds: string[]
  }>()
  const [infrequentDays, setInfrequentDays] = useState(90)
  const [recentImports, setRecentImports] = useState(false)
  const [resolving, setResolving] = useState(false)
  const [shuffled, setShuffled] = useState<string[] | null>(null)
  const [repeatOne, setRepeatOne] = useState(false)
  const clips = useRef<{ ids: string[]; index: number; until: number; pending: boolean } | null>(
    null,
  )
  const [clipStatus, setClipStatus] = useState('')
  const quickRequest = useRef(0)
  const transition = useRef<{ from: string; to: string; at: number; intro: number } | null>(null)
  const fading = useRef<(() => void) | null>(null)
  const transitioning = useRef(false)
  const switching = useRef(Promise.resolve())
  const audio = useRef<HTMLAudioElement>(null),
    current = useRef(''),
    pausedOnline = useRef<{ id: string; position: number } | null>(null),
    epoch = useRef(0),
    url = useRef('')
  const refresh = async () => setState(await host.state())
  const libraryChanged = useEffectEvent(async (removed: string[]) => {
    if (removed.includes(current.current)) await end(false)
    await refresh()
  })
  useEffect(() => host.onLibraryChanged((removed) => void libraryChanged(removed)), [])
  const heard = useEffectEvent((src: string) => {
    if (src.startsWith('fitbay-audio:'))
      void host
        .heardLocal(src)
        .then(refresh)
        .catch((e) => setError(String(e)))
  })
  useEffect(() => {
    if (!audio.current) return
    return observeListening(audio.current, (src) => heard(src))
  }, [])
  async function act(fn: () => Promise<unknown>) {
    try {
      setError('')
      await fn()
      await refresh()
      return true
    } catch (e) {
      setError(String(e).replace(/^Error:.*?Error: /, ' '))
      await refresh().catch(() => {})
      return false
    }
  }
  useEffect(() => {
    void host
      .state()
      .then((s) => {
        setState(s)
        setRepeatOne(s.repeatOne)
      })
      .catch((e) => setError(String(e)))
    let handledSettings = 0
    const mode = (v: Mode) => {
      const request = v.settingsRequest ?? 0
      if (request > handledSettings) {
        handledSettings = request
        const field =
          v.settingsTarget === 'keys.app' || v.settingsTarget === 'keys.global'
            ? v.settingsTarget
            : undefined
        const category = field ? 'keys' : v.settingsTarget
        if (isSettingsCategory(category)) {
          setSettingsCategory(category)
          requestAnimationFrame(() => {
            const pane = field
              ? document.getElementById('music-' + field.replace('.', '-'))
              : document.querySelector<HTMLElement>('.music-settings')
            pane?.focus()
            pane?.scrollIntoView({ block: 'start' })
          })
        }
        setTab('settings')
      }
      setLanguage(v.language === 'en' ? 'en' : 'zh-CN')
      setDocked(v.mode === 'docked')
      setPresentation(v.presentation)
    }
    void window.musicWindow.status().then(mode)
    const requestModel = () => {
      setSettingsCategory('model')
      setTab('settings')
    }
    window.addEventListener('music-model-required', requestModel)
    const unsubscribe = window.musicWindow.subscribe(mode)
    return () => {
      unsubscribe()
      window.removeEventListener('music-model-required', requestModel)
    }
  }, [setTab])
  useEffect(() => {
    if (tab !== 'library' && tab !== 'playlists') return
    let mounted = true
    const rescan = () =>
      void host
        .refreshLocal()
        .then(() => host.state())
        .then((s) => {
          if (mounted) setState(s)
        })
        .catch((e) => setError(String(e)))
    rescan()
    window.addEventListener('focus', rescan)
    return () => {
      mounted = false
      window.removeEventListener('focus', rescan)
    }
  }, [tab])
  const [generating, setGenerating] = useState(false)
  const retryingRecommendations = useRef(false)
  const batch = state?.batches[0]
  const running = batch?.state === 'running' || batch?.state === 'awaiting'
  const working =
    running ||
    generating ||
    !!state?.importJob.running ||
    state?.items.some((i) =>
      ['等候', '下载中', '待处理', '正在匹配', '正在保存', '正在校验'].includes(i.status),
    )
  useEffect(() => {
    if (working) {
      const t = setInterval(() => void host.state().then(setState), 200)
      return () => clearInterval(t)
    }
  }, [working])
  useEffect(() => {
    if (tab !== 'audition') return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    function update() {
      clearTimeout(timer)
      void host
        .state()
        .then((next) => {
          if (alive) setState(next)
        })
        .catch((e) => {
          if (alive) setError(String(e))
        })
      const midnight = new Date()
      midnight.setHours(24, 0, 0, 0)
      timer = setTimeout(update, Math.max(1, midnight.getTime() - Date.now()))
    }
    update()
    window.addEventListener('focus', update)
    return () => {
      alive = false
      clearTimeout(timer)
      window.removeEventListener('focus', update)
    }
  }, [tab])
  const batchRows = (state?.items ?? []).filter((row) => row.batch === batch?.id)
  const savedDaily = (row: Item) => row.status === '已入库' && !!row.localAvailable && !!row.localId
  const legacyDaily = !batch?.targetCount && batchRows.some((row) => row.daily)
  const details =
    batch?.details ??
    (legacyDaily
      ? batchRows
          .filter((row) => row.daily && !savedDaily(row))
          .map((row) => {
            const messages = [
              row.downloadSummary || legacySummaries[row.diagnosis],
              row.downloadError,
            ].filter(Boolean)
            const reason = [...new Set(messages)].join(' · ') || row.status
            return `${row.title} · ${row.artist}：${reason}`
          })
          .join('\n')
      : '')
  const rows = batchRows
    .filter((row) => (row.daily ? savedDaily(row) : row.status !== '已在曲库'))
    .slice(0, batch?.targetCount ?? 5)
  const moveIds = rows.flatMap((row) =>
    row.localId && moveSelection?.includes(row.localId) ? [row.localId] : [],
  )
  const downloaded = [...new Set(rows.flatMap((r) => (r.daily && r.localId ? [r.localId] : [])))]
  async function forBatches(items: Item[], action: (batch: string) => Promise<unknown>) {
    for (const id of new Set(items.map((item) => item.batch))) await action(id)
  }
  const inPlaylists = tab === 'playlists'
  const libraryPage = tab === 'library' || inPlaylists
  const requestedCollection = inPlaylists ? playlistCollection : libraryCollection
  const setCollection = inPlaylists ? setPlaylistCollection : setLibraryCollection
  const playlist = state?.playlists.find((p) => p.id === requestedCollection)
  const collection =
    requestedCollection === 'infrequent' ||
    ['recent', 'favorites'].includes(requestedCollection) ||
    playlist ||
    (requestedCollection !== 'all' &&
      state?.localTracks.some((track) => track.folder?.id === requestedCollection))
      ? requestedCollection
      : inPlaylists
        ? 'favorites'
        : 'all'
  const memberIds = new Set(playlist?.tracks)
  const recordings: PlaylistTrack[] = [
    ...(state?.localTracks ?? []),
    ...(state?.onlineTracks ?? []),
  ]
  const trackById = new Map(recordings.map((track) => [track.id, track]))
  const categoryRows = playlist
    ? playlistRows(playlist, trackById)
    : (state?.localTracks ?? []).filter(
        (row) =>
          (collection === 'all' && !!row.listed) ||
          (collection === 'favorites' && !!row.favorite) ||
          (collection === 'infrequent' &&
            !!row.listed &&
            (row.lastHeardAt ?? row.observedAt) <= Date.now() - infrequentDays * 86400000) ||
          memberIds.has(row.id) ||
          row.folder?.id === collection,
      )
  const librarySearch = useLibrarySearch(tab + '/' + collection)
  const search = librarySearch.query
  const setSearch = librarySearch.edit
  const searchMembers = librarySearch.ids && new Map(categoryRows.map((row) => [row.id, row]))
  const missingLyrics = useMissingLyrics(tab === 'library' && collection === 'all')
  const searchedRows = librarySearch.enabled
    ? librarySearch.ids && searchMembers
      ? librarySearch.ids.flatMap((id) => searchMembers.get(id) ?? [])
      : [...categoryRows]
    : filterLocalSongs(categoryRows, search)
  const missingIds = missingLyrics.ids
  const localRows = missingIds ? searchedRows.filter((row) => missingIds.has(row.id)) : searchedRows
  if (!search.trim() && !librarySearch.ids && collection === 'all' && recentImports)
    localRows.sort((a, b) =>
      a.origin !== 'online' && b.origin !== 'online' ? b.observedAt - a.observedAt : 0,
    )
  const queueable = (row: Item) => playable(row) || row.online
  const visibleQueue = libraryPage
    ? localRows.filter((row) => row.available).map((row) => row.id)
    : [...new Set(rows.filter(queueable).map((row) => row.localId ?? row.id))]
  const legacyQueue =
    state?.items
      .filter(
        (row) =>
          row.batch === state.items.find((item) => item.id === state.current)?.batch &&
          queueable(row),
      )
      .map((row) => row.id) ?? []
  const queue = state?.queue.length ? state.queue : legacyQueue
  const now = loadedId || state?.current || ''
  const available = new Set([
    ...recordings.filter((t) => t.available).map((t) => t.id),
    ...(state?.items ?? []).filter(playable).map((t) => t.id),
  ])
  const order = shuffled ?? queue
  const index = occurrenceIndex(order, now, state?.queueOccurrence)
  const navigable = new Set([
    ...available,
    ...(state?.items ?? []).filter((r) => r.online).map((r) => r.id),
  ])
  const playableQueue = queue.filter((id) => navigable.has(id))
  // 宿主诊断返回前仍可切换播放模式、增删队列。仅按最近提交的视图向前接续。
  const queueView = {
    queue,
    shuffled,
    navigable,
    currentId: state?.current,
    pending: state?.pendingAlbum,
  }
  const latestQueue = useRef(queueView)
  useEffect(() => {
    latestQueue.current = queueView
  })
  const localIdentity = (id: string) => {
    const row = state?.localTracks.find((t) => t.id === id)
    return row ? [row.size, row.duration, row.observedAt].join('-') : ''
  }
  function adjacentIndex(direction: number) {
    if (index < 0) return -1
    for (let step = 1; step < order.length; step++) {
      const next = index + step * direction
      if (!repeatOne && (next < 0 || next >= order.length)) break
      const position = (next + order.length) % order.length
      if (navigable.has(order[position])) return position
    }
    return -1
  }
  const following = adjacentIndex(1)
  const preceding = adjacentIndex(-1)
  function onQueue(input: string | string[], next: boolean) {
    const update = async () => {
      const latest = await host.state()
      const currentId = current.current || latest.current
      const added = new Set(typeof input === 'string' ? [input] : input)
      const albumIncludesCurrent = Array.isArray(input) && added.has(currentId)
      if (!albumIncludesCurrent) added.delete(currentId)
      function arrange(ids: string[]) {
        const currentIndex = occurrenceIndex(ids, currentId, latest.queueOccurrence)
        const result = ids.filter((key, i) => i === currentIndex || !added.has(key))
        if (currentId && !result.includes(currentId)) result.unshift(currentId)
        const anchor = occurrenceIndex(
          result,
          currentId,
          albumIncludesCurrent ? 0 : latest.queueOccurrence,
        )
        result.splice(next ? anchor + 1 : result.length, 0, ...added)
        return result
      }
      const ids = arrange(latest.queue.length ? latest.queue : legacyQueue)
      const pending = Array.isArray(input)
        ? input
        : latest.pendingAlbum.filter((id) => !added.has(id))
      const occurrence = albumIncludesCurrent ? 0 : latest.queueOccurrence
      await host.setQueue(ids, occurrence, pending)
      if (currentId === requested.current.id) playBatch.current.occurrence = occurrence
      setShuffled((prev) => prev && arrange(prev))
      await refresh()
    }
    const op = switching.current.then(update)
    switching.current = op.catch((e) => setError(String(e)))
  }
  async function playOrdered(id: string, ids: string[]) {
    setShuffled(null)
    setRepeatOne(false)
    if (repeatOne) await host.setRepeatOne(false)
    return play(id, ids, 0, true, [], 0)
  }
  async function playFromList(id: string, ids: string[]) {
    const playing = play(id, ids)
    const request = epoch.current
    await playing
    // 未获取到新录音或已被后一次切歌取代时，保留原随机顺序。
    if (shuffled && request === epoch.current && current.current === id) {
      const order = shuffleQueue(ids, id)
      setShuffled((previous) => previous && order)
    }
  }
  function startTrack(id: string, ids = visibleQueue) {
    if (current.current === id && audio.current) {
      ++epoch.current
      if (audio.current.paused)
        return play(id, ids, state?.queueOccurrence, false, state?.pendingAlbum)
      return pauseTrack()
    }
    return playFromList(id, ids)
  }
  async function pauseTrack() {
    const el = audio.current
    if (!el) return
    if (clips.current?.pending) clearQuick()
    fading.current?.()
    el.pause()
    setPaused(true)
    const id = current.current
    if (!id.startsWith('online-recording-')) return
    const src = el.src
    const position = el.currentTime
    const duration = el.duration
    pausedOnline.current = { id, position }
    current.current = ''
    el.removeAttribute('src')
    el.load()
    try {
      await host.progress(id, position, duration)
    } finally {
      await host.release(src)
    }
  }
  function resumeOrStart() {
    if (!primary) return Promise.resolve()
    if (primary === now && queue.includes(primary))
      return navigate(primary, queue, state?.queueOccurrence, false, state?.pendingAlbum)
    if (queue.length && order.includes(primary))
      return navigate(primary, queue, state?.queueOccurrence, false, state?.pendingAlbum)
    if (shuffled) {
      const nextOrder = shuffleQueue(visibleQueue)
      setShuffled(nextOrder)
      return navigate(nextOrder[0], visibleQueue)
    }
    return navigate(primary, visibleQueue)
  }
  function play(
    id: string,
    ids = visibleQueue,
    occurrence = 0,
    restart = false,
    pendingAlbum: string[] = [],
    startAt?: number,
    renewGrant = false,
    context?: 'clip' | 'transition' | 'skipFailed',
  ) {
    if (context !== 'clip') clearQuick()
    if (context !== 'transition') fading.current?.()
    const seq = ++epoch.current
    requested.current = { id, seq, src: current.current === id ? (audio.current?.src ?? '') : '' }
    setPlayError(undefined)
    if (context !== 'skipFailed') setOnlineFailure(undefined)
    const onlineTrack =
      id.startsWith('online-recording-') || !!state?.items.find((r) => r.id === id)?.online
    const fail = (reason: unknown) => {
      if (seq === epoch.current) setPlayError({ id, reason: String(reason), online: onlineTrack })
    }
    // Keep queue writes ordered while allowing a new track to interrupt a slow decoder.
    function startAudio(el: HTMLAudioElement) {
      if (seq !== epoch.current) return
      void el.play().catch((error) => {
        if (error.name !== 'AbortError') fail(error)
      })
    }
    const run = async () => {
      const el = audio.current
      if (!el || seq !== epoch.current) return
      if (current.current === id && !renewGrant) {
        // 同一音频可在队列中出现两次。复用解码器时也要切换错误恢复位置。
        playBatch.current.ids = ids
        playBatch.current.occurrence = occurrence
        if (startAt !== undefined || restart) el.currentTime = startAt ?? 0
        await host.playQueue(id, ids, el.currentTime, occurrence, pendingAlbum)
        startAudio(el)
        return
      }
      if (current.current) await host.progress(current.current, el.currentTime, el.duration)
      const local = trackById.get(id)
      const item = state?.items.find((r) => r.id === id)
      const stream = local || id.startsWith('online-recording-') || item?.online || item?.daily
      const batch = playBatch.current
      if (
        !batch.scope ||
        (ids[0] === id && occurrence === 0 && restart) ||
        batch.ids.length !== ids.length ||
        ids.some((key, i) => batch.ids[i] !== key)
      )
        batch.scope = crypto.randomUUID()
      batch.ids = ids
      batch.occurrence = occurrence
      const src = stream
        ? await host.localSource(id, batch.scope)
        : URL.createObjectURL(new Blob([await host.bytes(id)], { type: 'audio/wav' }))
      if (seq !== epoch.current) {
        if (!stream) URL.revokeObjectURL(src)
        else await host.release(src)
        return
      }
      el.pause()
      if (url.current) URL.revokeObjectURL(url.current)
      current.current = id
      setLoadedId(id)
      url.current = stream ? '' : src
      const checkpoint = pausedOnline.current
      pausedOnline.current = null
      const resume =
        checkpoint?.id === id
          ? checkpoint.position
          : id === state?.current &&
              state.position <
                ((local?.duration || item?.audioDuration) ??
                  (local?.origin === 'online' ? Infinity : 20)) -
                  0.1
            ? state.position
            : 0
      requested.current.src = src
      el.src = src
      el.currentTime = startAt ?? (restart ? 0 : resume)
      setTime(el.currentTime)
      await host.playQueue(id, ids, el.currentTime, occurrence, pendingAlbum)
      startAudio(el)
    }
    const operation = switching.current.then(run).catch(fail)
    switching.current = operation.catch(() => {})
    return operation
  }
  async function navigate(
    id: string,
    ids: string[],
    occurrence = 0,
    restart = false,
    pendingAlbum: string[] = [],
    context?: 'skipFailed',
  ) {
    const row = state?.items.find((r) => r.id === id)
    if (row?.online && !playable(row)) await audition(row, undefined, undefined, ids)
    else await play(id, ids, occurrence, restart, pendingAlbum, undefined, false, context)
  }
  async function playSearchResult(key: string, quality?: string) {
    const request = ++epoch.current
    setPlayError(undefined)
    setOnlineFailure(undefined)
    let id: string
    try {
      id = await host.rememberOnline(key, quality)
    } catch (error) {
      if (request === epoch.current) throw Error(playbackReason(String(error), language, true))
      return
    }
    if (request !== epoch.current) return
    const ids = queue.includes(id) ? queue : [...queue, id]
    if (shuffled && !shuffled.includes(id)) setShuffled([...shuffled, id])
    try {
      const position = current.current === id ? audio.current?.currentTime : undefined
      await play(id, ids, 0, false, [], position, true)
    } finally {
      await refresh()
    }
  }
  async function addSearchResult(playlistId: string, key: string) {
    const id = await host.rememberOnline(key)
    const receipt = await host.setMembership(playlistId, id, true)
    await refresh()
    return Boolean(receipt && 'added' in receipt && receipt.added)
  }
  function remainingAlbum(pending: string[] | undefined, target: string) {
    if (!pending) return []
    const at = pending.indexOf(target)
    return at >= 0 ? pending.slice(at + 1) : []
  }
  async function recoverOnline(id: string, src: string) {
    const seq = epoch.current
    current.current = ''
    setLoadedId('')
    const failure = await host.mediaFailed(id, src)
    if (seq !== epoch.current) return
    const view = latestQueue.current
    const { occurrence, ids: requestedIds } = playBatch.current
    const committed = view.currentId === id && view.queue.includes(id)
    // 持久化原始队列，按可见顺序寻找下一首。快照未返回时沿用播放请求的队列。
    const ids = committed ? view.queue : requestedIds
    const sequence = view.shuffled?.includes(id) ? view.shuffled : ids
    setOnlineFailure({
      id,
      ids,
      occurrence,
      message: '音频传输或解码失败',
      choices: [],
      ...failure,
    })
    const position = occurrenceIndex(sequence, id, occurrence)
    // 失败只向后扫描，不因单曲循环或下一轮随机播放而反复重试。
    for (let i = position + 1; position >= 0 && i < sequence.length; i++) {
      const next = sequence[i]
      if (!view.navigable.has(next) || (sequence !== ids && !ids.includes(next))) continue
      await navigate(
        next,
        ids,
        occurrenceAt(sequence, i),
        true,
        committed ? remainingAlbum(view.pending, next) : [],
        'skipFailed',
      )
      break
    }
    await refresh()
  }
  function navigateAt(position: number) {
    const target = order[position]
    return navigate(
      target,
      queue,
      occurrenceAt(order, position),
      true,
      position > index ? remainingAlbum(state?.pendingAlbum, target) : [],
    )
  }
  async function next() {
    if (following >= 0) await navigateAt(following)
    else if (shuffled && playableQueue.length) {
      const round = upcomingRound ?? shuffleQueue(playableQueue)
      setShuffled(round)
      await navigate(round[0], queue)
    }
  }
  async function finishTrack() {
    if (clips.current) {
      await quickNext()
      return
    }
    if (transitioning.current) return
    if (following > index && state?.pendingAlbum.includes(order[following])) {
      await navigateAt(following)
      return
    }
    if (repeatOne && audio.current && current.current) {
      audio.current.currentTime = 0
      await audio.current.play()
    } else await next()
  }
  async function end(clean = true) {
    clearQuick()
    fading.current?.()
    const stopping = ++epoch.current
    setPlayError(undefined)
    setOnlineFailure(undefined)
    if (resolving) await host.lxCancel()
    if (stopping !== epoch.current) return
    const el = audio.current
    pausedOnline.current = null
    if (el) {
      el.pause()
      setPaused(true)
      if (current.current) await host.progress(current.current, el.currentTime, el.duration)
      if (stopping !== epoch.current) return
      current.current = ''
      setLoadedId('')
      el.removeAttribute('src')
      el.load()
    }
    URL.revokeObjectURL(url.current)
    await host.release()
    if (clean && stopping === epoch.current) await host.clean()
  }
  const selected = rows.filter((i) => i.checked)
  // biome-ignore lint/correctness/useExhaustiveDependencies: changing recordings invalidates a pending credit click.
  useEffect(() => {
    cancelCredit()
  }, [now])
  const active = trackById.get(now) ?? state?.items.find((i) => i.id === now)
  const localMode = active ? 'duration' in active : libraryPage
  const elapsed = current.current ? time : (state?.position ?? 0)
  const [lyricsOpen, setLyricsOpen] = useState(false)
  const previousTab = useRef('library')
  const showPlayer = tab === 'playing'
  const isDiscovery = tab === 'download' || tab === 'audition'
  const publicMode = Boolean(publicModes[tab])
  const referencePreview = useReferencePreview(
    referenceSelection,
    state && tab === 'audition' && !settingsOpen
      ? `${publicMode ? 'lists' : 'songs'}:${state.albumRevision}:${state.referenceRevision}`
      : undefined,
  )
  const [editedWeight, setEditedWeight] = useState<number>()
  const referenceControls = {
    weight: editedWeight ?? state?.prefs.requestWeight ?? 80,
    setWeight: async (value: number) => {
      setEditedWeight(value)
      try {
        await window.music.setListeningPreference('requestWeight', String(value))
      } catch (error) {
        setEditedWeight(undefined)
        throw error
      }
    },
    result: referencePreview,
    selection: referenceSelection,
    change: setReferenceSelection,
    openSettings: () => openSettings('model'),
  }

  const needLyrics = lyricsOpen || showPlayer
  // 在线歌单仍以原录音排队；本地副本的封面、歌词和校准统一使用曲库标识。
  const localCopy = active && 'localCopy' in active ? active.localCopy : null
  const lyricId = localCopy || now
  const coverId =
    localCopy || (active && ('duration' in active ? active.id : active.localId)) || undefined
  const favoriteTrack = coverId ? trackById.get(coverId) : undefined
  const favoriteButton = favoriteTrack && favoriteTrack.origin !== 'online' && (
    <Button
      appearance="subtle"
      size="small"
      className="music-favorite"
      aria-label="收藏当前歌曲"
      aria-pressed={!!favoriteTrack.favorite}
      title={favoriteTrack.favorite ? '取消收藏' : '加入我的收藏'}
      icon={<Heart size={15} fill={favoriteTrack.favorite ? 'currentColor' : 'none'} />}
      onClick={() => void act(() => host.setFavorite(favoriteTrack.id, !favoriteTrack.favorite))}
    />
  )
  function openPlayer() {
    if (!showPlayer) previousTab.current = tab
    setTab('playing')
    if (presentation === 'bar') void act(() => window.musicWindow.present('full'))
  }
  const [lyricsLocked, setLyricsLocked] = useState(false)
  useEffect(() => host.onLyricLocked(setLyricsLocked), [])
  const [lyrics, setLyrics] = useState<{
    id: string
    lines: LyricLine[]
  }>()
  useEffect(() => {
    if (!needLyrics || !lyricId) return
    let revision = 0
    function refreshLyrics() {
      const request = ++revision
      void host
        .lyrics(lyricId, true)
        .then((lines) => {
          if (request === revision) setLyrics({ id: lyricId, lines })
        })
        .catch(() => {
          if (request === revision) setLyrics({ id: lyricId, lines: [] })
        })
    }
    const unsubscribe = host.onLyricsSaved(refreshLyrics)
    refreshLyrics()
    return () => {
      revision++
      unsubscribe()
    }
  }, [needLyrics, lyricId])
  const lines = lyrics?.id === lyricId ? lyrics.lines : undefined
  const [timing, setTiming] = useState({ id: '', ms: 0 })
  const timingRequest = useRef(0)
  useEffect(() => {
    if (!lyricId || lines?.[0]?.[0] == null) return
    const request = ++timingRequest.current
    void host
      .lyricTiming(lyricId)
      .then((ms) => {
        if (request === timingRequest.current) setTiming({ id: lyricId, ms })
      })
      .catch((e) => setError(String(e)))
    return () => {
      timingRequest.current++
    }
  }, [lyricId, lines])
  const offset = timing.id === lyricId ? timing.ms : 0
  async function adjustTiming(step: 'earlier' | 'later' | 'reset') {
    const request = ++timingRequest.current
    try {
      const ms = await host.lyricTiming(lyricId, step)
      if (request === timingRequest.current) setTiming({ id: lyricId, ms })
    } catch (e) {
      setError(String(e))
    }
  }
  let activeLine = -1
  if (lines) {
    for (const [index, [at]] of lines.entries()) {
      if (at === null || at + offset / 1000 > elapsed) break
      activeLine = index
    }
  }
  const lyricLayout = state?.prefs.lyricLayout
  const lyricLanguage = state?.prefs.lyricLanguage
  const lyricSize = state?.prefs.lyricSize
  useEffect(() => {
    if (!lyricsOpen || !lyricSize) return
    const groups =
      lines && activeLine >= 0 && lines[activeLine][1]
        ? lines
            .slice(activeLine, activeLine + (lyricLayout === 'double' ? 2 : 1))
            .filter(([, original]) => original)
            .map(([at, original, translation]) => ({
              id: `${now}/${at}`,
              original,
              translation: lyricLanguage === 'bilingual' ? translation : undefined,
            }))
        : []
    void host.lyricLine(groups).catch(() => {})
  }, [lines, now, activeLine, lyricLayout, lyricLanguage, lyricSize, lyricsOpen])
  const clock = formatTime
  const duration =
    audio.current?.duration ||
    (active ? ('duration' in active ? active.duration : (active.audioDuration ?? 20)) : 0)
  const primary =
    active && available.has(active.id)
      ? active.id
      : (order.find((id) => navigable.has(id)) ?? visibleQueue[0])
  const resumeLabel =
    !current.current && active && available.has(active.id)
      ? '从 ' + Math.floor(elapsed) + ' 秒继续'
      : '播放'
  const pauseOnDisconnect = useEffectEvent(() => {
    void act(pauseTrack)
  })
  useOutputDevice(audio, state?.prefs, pauseOnDisconnect, setError)
  const startupApplied = useRef(false)
  const restorePlayback = useEffectEvent(() => {
    if (!state || startupApplied.current) return
    startupApplied.current = true
    if (
      state.prefs.startup === 'pause' ||
      !state.current ||
      !navigable.has(state.current) ||
      current.current ||
      epoch.current
    )
      return
    void act(() =>
      navigate(
        state.current,
        queue.length ? queue : [state.current],
        state.queueOccurrence,
        state.prefs.startup === 'beginning',
        state.pendingAlbum,
      ),
    )
  })
  const hasSnapshot = !!state
  useEffect(() => {
    if (hasSnapshot) restorePlayback()
  }, [hasSnapshot])
  function togglePlayback() {
    if (clips.current?.pending || (audio.current && !audio.current.paused)) {
      ++epoch.current
      void act(pauseTrack)
    } else void act(resumeOrStart)
  }
  const volumeStep = useRef<((delta: number) => void) | null>(null)
  const transport = useEffectEvent((action: TransportAction) => {
    if (action === 'volumeUp' || action === 'volumeDown')
      volumeStep.current?.(action === 'volumeUp' ? 5 : -5)
    else if (action === 'toggle') togglePlayback()
    else if (action === 'previous' && preceding >= 0) void act(() => navigateAt(preceding))
    else if (action === 'next' && canNext) void act(next)
  })
  const composingShortcut = useRef(false)
  useEffect(() => {
    const start = () => {
      composingShortcut.current = true
    }
    const end = () => {
      composingShortcut.current = false
    }
    window.addEventListener('compositionstart', start)
    window.addEventListener('compositionend', end)
    window.addEventListener('blur', end)
    const unsubscribe = window.musicWindow.onTransport((action) => {
      const editing = document.activeElement?.matches(
        'textarea,select,input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]),[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="combobox"]',
      )
      if (document.hasFocus() && (composingShortcut.current || editing)) return
      transport(action)
    })
    return () => {
      unsubscribe()
      window.removeEventListener('compositionstart', start)
      window.removeEventListener('compositionend', end)
      window.removeEventListener('blur', end)
    }
  }, [])
  const localShortcut = useEffectEvent((e: globalThis.KeyboardEvent) => {
    if (
      !state?.prefs.appKeys ||
      e.defaultPrevented ||
      e.isComposing ||
      composingShortcut.current ||
      e.repeat ||
      e.keyCode === 229 ||
      !(e.target instanceof Element) ||
      shortcutInput(e.target)
    )
      return
    if (e.key === ' ' && e.target.closest('button,a,[role="button"]')) return
    const chord = recordShortcut(e)
    const action = Object.entries(state.prefs.appShortcuts).find(
      ([, value]) => value && value === chord,
    )?.[0] as TransportAction | undefined
    if (action) {
      e.preventDefault()
      transport(action)
    }
  })
  useEffect(() => {
    const keydown = (e: globalThis.KeyboardEvent) => localShortcut(e)
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [])
  const canPrevious = preceding >= 0
  const canToggle = Boolean(primary)
  const canNext =
    !resolving && Boolean(following >= 0 || (shuffled && index >= 0 && playableQueue.length))
  const modeName = shuffled ? '随机播放' : repeatOne ? '单曲循环' : '顺序播放'
  const nextModeName = shuffled ? '单曲循环' : repeatOne ? '顺序播放' : '随机播放'
  const [upcomingRound, setUpcomingRound] = useState<string[] | null>(null)
  const roundIds = shuffled && following < 0 && index >= 0 ? JSON.stringify(playableQueue) : ''
  useEffect(() => {
    if (!roundIds) {
      setUpcomingRound(null)
      return
    }
    const round = shuffleQueue(JSON.parse(roundIds))
    if (round.length > 1 && round[0] === now) {
      const swap = 1 + Math.floor(Math.random() * (round.length - 1))
      ;[round[0], round[swap]] = [round[swap], round[0]]
    }
    setUpcomingRound(round)
  }, [roundIds, now])
  function clearQuick() {
    quickRequest.current++
    clips.current = null
    setClipStatus('')
  }
  async function quickAt(ids: string[], index: number) {
    if (!ids[index]) {
      await end(false)
      return
    }
    const request = ++quickRequest.current
    const id = ids[index]
    clips.current = { ids, index, until: Infinity, pending: true }
    setClipStatus('正在分析试听片段')
    const cue = await listeningCues(id, localIdentity(id))
    if (request !== quickRequest.current) return
    const clip = { ids, index, until: cue?.end ?? 20, pending: true }
    clips.current = clip
    setClipStatus(`${index + 1}/${ids.length} · ${cue ? '代表片段' : '普通试听'}`)
    try {
      await play(id, ids, 0, true, [], cue?.start ?? 0, false, 'clip')
    } catch (error) {
      if (clips.current === clip) clearQuick()
      throw error
    } finally {
      clip.pending = false
    }
  }
  async function quickNext() {
    const clip = clips.current
    if (clip && !clip.pending) await quickAt(clip.ids, clip.index + 1)
  }
  const blendTarget =
    shuffled && !state?.pendingAlbum.length && !clipStatus
      ? (order[following] ?? upcomingRound?.[0] ?? '')
      : ''
  const fromIdentity = localIdentity(now),
    toIdentity = localIdentity(blendTarget)
  useEffect(() => {
    transition.current = null
    let alive = true
    if (fromIdentity && toIdentity && now !== blendTarget) {
      void Promise.all([
        listeningCues(now, fromIdentity),
        listeningCues(blendTarget, toIdentity),
      ]).then(([a, b]) => {
        if (alive && a && b && a.last - a.first > 3 && b.last - b.first > 3)
          transition.current = { from: now, to: blendTarget, at: a.last - 1.2, intro: b.first }
      })
    }
    return () => {
      alive = false
      transition.current = null
    }
  }, [now, blendTarget, fromIdentity, toIdentity])
  async function blend(el: HTMLAudioElement) {
    const pair = transition.current
    if (
      !pair ||
      transitioning.current ||
      el.paused ||
      pair.from !== current.current ||
      pair.to !== blendTarget ||
      el.currentTime < pair.at
    )
      return
    transition.current = null
    transitioning.current = true
    const tail = new Audio(el.src)
    tail.muted = el.muted
    tail.volume = el.volume
    tail.currentTime = el.currentTime
    const level = el.volume
    let timer: ReturnType<typeof setInterval> | undefined
    let live = true
    const stop = () => {
      live = false
      clearInterval(timer)
      tail.pause()
      tail.removeAttribute('src')
      tail.load()
      if (el.volume === applied) el.volume = level
      fading.current = null
      transitioning.current = false
    }
    let applied = level
    fading.current = stop
    try {
      if (el.sinkId) await tail.setSinkId(el.sinkId)
      if (!live) return
      await tail.play()
      if (!live) return
      applied = 0
      el.volume = applied
      if (following < 0 && upcomingRound) setShuffled(upcomingRound)
      await play(
        pair.to,
        queue,
        following < 0 ? 0 : occurrenceAt(order, following),
        true,
        [],
        pair.intro,
        false,
        'transition',
      )
      if (!live) return
      const start = performance.now()
      timer = setInterval(() => {
        if (el.paused || el.muted !== tail.muted || el.volume !== applied) {
          stop()
          return
        }
        const progress = Math.min(1, (performance.now() - start) / 850)
        applied = level * progress
        el.volume = applied
        tail.volume = level * (1 - progress)
        if (progress === 1) stop()
      }, 30)
    } catch {
      if (live) stop()
      if (el.ended && current.current === pair.from) void act(next)
    }
  }
  useEffect(
    () => () => {
      fading.current?.()
      quickRequest.current++
    },
    [],
  )
  useEffect(() => {
    window.musicWindow.thumbnailState({
      paused,
      previous: canPrevious,
      toggle: canToggle,
      next: canNext,
    })
  }, [paused, canPrevious, canToggle, canNext])
  async function audition(row: Item, key?: string, quality?: string, queueIds = visibleQueue) {
    const request = ++epoch.current
    setPlayError(undefined)
    setOnlineFailure(undefined)
    setResolving(true)
    try {
      if (!key || !quality) {
        const result = await host.lxSearch(row.id)
        if (request !== epoch.current) return
        if (!result.items.length) throw Error('音乐源中没有找到此录音')
        const exact = result.items.filter(
          (v) =>
            v.title.trim().toLocaleLowerCase() === row.title.trim().toLocaleLowerCase() &&
            v.artist.trim().toLocaleLowerCase() === row.artist.trim().toLocaleLowerCase(),
        )
        if (exact.length !== 1) {
          setDiscoveryMode('audition')
          setPublicModes((modes) => ({ ...modes, audition: false }))
          setTab('audition')
          setOnline({ row, result, queueIds })
          return
        }
        key = exact[0].key
        quality = result.quality.includes('320k') ? '320k' : result.quality[0]
      }
      await host.lxPreview(row.id, key, quality)
      setOnline(undefined)
      await refresh()
      if (request === epoch.current) await play(row.id, queueIds)
    } catch (e) {
      if (request === epoch.current) setPlayError({ id: row.id, reason: String(e), online: true })
    } finally {
      setResolving(false)
    }
  }
  const [helpOpen, setHelpOpen] = useState(false)
  const restoreBar = useRef(false)
  const help = (
    <MusicGuide
      open={helpOpen && presentation !== 'bar'}
      onOpen={() => {
        if (presentation !== 'bar') {
          setHelpOpen(true)
          return
        }
        void window.musicWindow
          .present('full')
          .then(() => {
            restoreBar.current = true
            setHelpOpen(true)
          })
          .catch((e) => setError(String(e)))
      }}
      onClose={() => {
        setHelpOpen(false)
        if (restoreBar.current) {
          restoreBar.current = false
          void window.musicWindow.present('bar').catch((e) => setError(String(e)))
        }
      }}
    />
  )
  const content = (
    <ComponentTheme
      surface={docked ? 'embedded' : 'window'}
      className={
        presentation === 'bar'
          ? 'music-shell music-bar-only'
          : settingsOpen
            ? 'music-shell music-settings-open'
            : 'music-shell'
      }
    >
      {settingsOpen && state && presentation !== 'bar' && (
        <div className="music-settings-page">
          <div className="music-settings-help">{help}</div>
          <MusicSettings
            plugins={
              <PluginSettings
                rows={pluginRows}
                reload={refreshPlugins}
                open={(id) => {
                  setSelectedPlugin(id)
                  setTab('extensions')
                }}
              />
            }
            onBack={() => {
              setSettingsOpen(false)
              requestAnimationFrame(() =>
                document.querySelector<HTMLButtonElement>('button[aria-label="音乐设置"]')?.focus(),
              )
            }}
            category={settingsCategory}
            selectCategory={(category) => {
              setSettingsCategory(category)
            }}
            script={script}
            models={state.models}
            prefs={state.prefs}
            job={state.importJob}
            refresh={refresh}
          />
        </div>
      )}
      {!docked && (
        <header className="music-header">
          <div className="music-mark">
            <AudioLines size={21} />
          </div>
          <div className="music-heading">
            <h1>Music</h1>
            <small>
              {
                {
                  playing: '正在播放',
                  download: '找歌',
                  library: '曲库',
                  playlists: '歌单',
                  settings: '音乐设置',
                  audition: '找歌',
                  feed: '歌手',
                }[tab]
              }
            </small>
          </div>
        </header>
      )}
      <div className="music-navigation">
        <TabList
          className="music-tabs"
          aria-label="音乐页面"
          selectedValue={tab === 'audition' ? 'download' : tab}
          onTabSelect={(_, data) => {
            setSearch('')
            setTab(data.value === 'download' ? discoveryMode : String(data.value))
          }}
        >
          <Tab
            data-guide-anchor="library"
            value="library"
            onClick={() => {
              if (tab === 'library') {
                catalog.closeCatalog()
                resetLibrary((n) => n + 1)
                setLibraryCollection('all')
                setSearch('')
              }
            }}
          >
            曲库
          </Tab>
          <Tab data-guide-anchor="playlists" value="playlists">
            歌单
          </Tab>
          <Tab value="download">找歌</Tab>
          <Tab value="feed">歌手</Tab>
          {pluginRows.some((r) => r.installed) && <Tab value="extensions">扩展</Tab>}
        </TabList>
        <div className="music-view-actions">
          {libraryPage && !settingsOpen && presentation === 'full' && (
            <LanShare playlists={state?.playlists ?? []} current={playlist?.id} />
          )}
          <DownloadTasks batch={batch} saved={downloaded.length} />
          {!settingsOpen && presentation !== 'bar' && help}
          <SettingsGear
            label="音乐设置"
            onClick={() => {
              openSettings(settingsCategory)
            }}
          />
          <Button
            appearance="subtle"
            size="small"
            className="music-collapse"
            aria-label="只显示播放栏"
            title="只显示播放栏"
            icon={<PanelBottomClose size={17} />}
            onClick={() => void act(() => window.musicWindow.present('bar'))}
          />
          <Button
            appearance="subtle"
            size="small"
            className="music-hide-extra"
            aria-label="隐藏到后台"
            title="隐藏到后台"
            icon={<PanelTopClose size={17} />}
            onClick={() => void act(() => window.musicWindow.present('background'))}
          />
        </div>
      </div>

      {removal && (
        <div className="playlist-undo" role="status">
          <span>
            {language === 'en'
              ? `Removed from playlist: ${removal.count}`
              : `已从歌单移除 ${removal.count} 首`}
          </span>
          <Button
            size="small"
            onClick={() => {
              setRemoval(null)
              void act(() => host.undoMembership(removal.token))
            }}
          >
            {language === 'en' ? 'Undo' : '撤销'}
          </Button>
        </div>
      )}
      <main
        key={isDiscovery ? 'discovery' : tab}
        ref={catalog.locations.length ? undefined : catalog.layout}
        className="music-scroll"
        data-page={tab}
        hidden={catalog.locations.length > 0}
        style={catalog.locations.length ? { display: 'none' } : undefined}
      >
        {showPlayer ? (
          <NowPlaying
            actions={{
              play: playSearchResult,
              add: addSearchResult,
              playlists: state?.playlists.filter((p) => !p.system) ?? [],
            }}
            trackId={now}
            title={active?.title ?? '尚未播放'}
            artistCredits={active && 'artistCredits' in active ? active.artistCredits : undefined}
            artist={active?.artist ?? ''}
            album={active && songAlbum(active)}
            coverId={coverId}
            revision={state?.albumRevision}
            lines={now ? lines : []}
            activeLine={activeLine}
            offset={offset}
            adjustTiming={adjustTiming}
            seek={(at) =>
              void act(() =>
                play(
                  now,
                  queue,
                  state?.queueOccurrence,
                  false,
                  state?.pendingAlbum,
                  Math.max(0, at),
                ),
              )
            }
            back={() => setTab(previousTab.current)}
          />
        ) : libraryPage ? (
          <LibraryPane
            key={tab + libraryVisit}
            scope={inPlaylists ? 'playlists' : 'library'}
            releaseActions={{
              play: playSearchResult,
              add: addSearchResult,
              playlists: state?.playlists.filter((p) => !p.system) ?? [],
            }}
            albumRevision={state?.albumRevision ?? 0}
            favorite={(id, on) => act(() => host.setFavorite(id, on))}
            addFavorites={async (ids) => {
              let added = 0
              const ok = await act(async () => {
                added = await host.setFavorite(ids, true)
              })
              return ok ? added : null
            }}
            rows={localRows}
            missing={missingLyrics}
            onlineSongs={state?.onlineTracks ?? []}
            members={categoryRows}
            recentImports={recentImports}
            setRecentImports={setRecentImports}
            refreshDownloads={() => host.state().then(setState)}
            downloadSelected={async (ids) => {
              let result: SelectionDownload[] = []
              await act(async () => {
                result = await host.downloadSelection(ids)
              })
              return result
            }}
            total={categoryRows.length}
            tracks={state?.localTracks ?? []}
            sidebarOrder={state?.sidebarOrder}
            moveSidebarItem={(group, id, target, after) =>
              act(() => host.moveSidebarItem(group, id, target, after))
            }
            playlists={state?.playlists ?? []}
            setPlaylistSort={(id, sort, descending) =>
              act(() => host.setPlaylistSort(id, sort, descending))
            }
            movePlaylistTrack={(id, track, target, after) =>
              act(() => host.movePlaylistTrack(id, track, target, after))
            }
            collection={collection}
            days={infrequentDays}
            changeDays={setInfrequentDays}
            select={(id) => {
              setCollection(id)
              setSearch('')
              if (id === 'system-recommendations') void act(() => host.refreshLocal())
            }}
            create={(name, tracks) =>
              act(async () => {
                const id = await host.createPlaylist(name, tracks)
                if (tab === 'library') return
                setPlaylistCollection(id)
                setTab('playlists')
                setSearch('')
              })
            }
            membership={(list, id, added) =>
              act(async () => {
                const receipt = await host.setMembership(list, id, added)
                if (receipt && 'token' in receipt) setRemoval(receipt)
              })
            }
            exportList={(id) => act(() => host.exportPlaylist(id))}
            librarySearch={librarySearch}
            search={search}
            setSearch={setSearch}
            job={state?.importJob}
            active={now}
            playing={!paused}
            importLocal={(mode) => void act(() => host.importLocal(mode))}
            cancel={() => void act(() => host.cancelImport())}
            play={(id, ids) => void act(() => startTrack(id, ids))}
            relocate={(id) => void act(() => host.relocateLocal(id))}
            error={error}
            queueAlbumNext={(ids) => onQueue(ids, true)}
            onQueue={onQueue}
            dismiss={(id) => void act(() => host.dismissRecommendation(id))}
            playRow={(id) => void act(() => playFromList(id, visibleQueue))}
            playAlbum={(id, ids, wholeAlbum) =>
              void act(async () => {
                if (wholeAlbum) return playOrdered(id, ids)
                return playFromList(id, ids)
              })
            }
            renameList={(id, name) => act(() => host.renamePlaylist(id, name))}
            deleteList={(id) => act(() => host.deletePlaylist(id))}
            openFolder={(id) => void act(() => host.openFolder(id))}
            removeFolder={(id) =>
              act(async () => {
                const removed = await host.removeFolder(id)
                if (removed.includes(current.current)) await end(false)
              })
            }
            remove={async (id, trash) => {
              let removed = false
              const ok = await act(async () => {
                if (trash) {
                  try {
                    if (!(await host.trashLocal(id))) return
                  } catch (error) {
                    const playing = current.current
                    if (playing) {
                      const latest = await host.state()
                      if (
                        current.current === playing &&
                        !latest.current &&
                        !latest.localTracks.some((row) => row.id === playing) &&
                        !latest.items.some((row) => row.id === playing && row.localId)
                      )
                        await end(false)
                    }
                    throw error
                  }
                } else await host.removeLocal(id)
                removed = true
                if (Array.isArray(id) ? id.includes(current.current) : id === current.current)
                  await end(false)
              })
              return ok && (removed || collection !== 'infrequent')
            }}
          />
        ) : tab === 'extensions' ? (
          <PluginPage
            rows={pluginRows}
            selected={selectedPlugin}
            select={setSelectedPlugin}
            tracks={state?.localTracks ?? []}
            activeId={now}
            audio={audio.current}
            play={(id, ids) =>
              void act(() =>
                ids ? playOrdered(id, ids) : startTrack(id, queue.includes(id) ? queue : [id]),
              )
            }
            refresh={refresh}
          />
        ) : tab === 'feed' ? (
          <ArtistReleases
            play={playSearchResult}
            local={state?.localTracks ?? []}
            songs={state?.onlineTracks ?? []}
            playCollected={(id, ids) => void act(() => playOrdered(id, ids))}
          />
        ) : (
          <div className="discovery-layout">
            <DiscoveryNavigation
              ai={tab === 'audition'}
              publicMode={publicMode}
              selectAI={(ai) => {
                const mode = ai ? 'audition' : 'download'
                setDiscoveryMode(mode)
                setTab(mode)
              }}
              selectLists={(lists) => setPublicModes((modes) => ({ ...modes, [tab]: lists }))}
            />
            <DiscoveryView active={tab === 'download' && !publicMode}>
              <DownloadPane
                query={searchQuery}
                setQuery={setSearchQuery}
                preferredQuality={state?.prefs.quality}
                onPlay={playSearchResult}
                onAdd={addSearchResult}
                refresh={refresh}
              />
            </DiscoveryView>
            {['download', 'audition'].map((mode) => (
              <DiscoveryView key={mode} active={tab === mode && publicMode}>
                <PublicPlaylists
                  playlists={state?.playlists.filter((list) => !list.system) ?? []}
                  play={(ids) => playOrdered(ids[0], ids)}
                  refresh={refresh}
                  ai={mode === 'audition'}
                  references={
                    mode === 'audition' && tab === mode && publicMode && !settingsOpen
                      ? referenceControls
                      : undefined
                  }
                />
              </DiscoveryView>
            ))}
            <DiscoveryView active={tab === 'audition' && !publicMode}>
              {state && (
                <RecommendationComposer
                  references={
                    tab === 'audition' && !publicMode && !settingsOpen
                      ? referenceControls
                      : undefined
                  }
                  currentSong={active}
                  activeTarget={running ? batch?.targetCount : null}
                  running={running}
                  models={state.models}
                  openSettings={() => openSettings('model')}
                  description={recommendationDraft ?? state.draft}
                  edit={editRecommendation}
                  count={recommendationCount}
                  setCount={setRecommendationCount}
                  onGenerating={setGenerating}
                  refresh={refresh}
                />
              )}
              <section className="music-list">
                <div className="music-section-head">
                  <h2>本次推荐</h2>
                  {(batch?.targetCount || legacyDaily) && (
                    <div className="music-batch-status">
                      {batch?.targetCount ? (
                        <div className="music-batch-progress">
                          <p role="status">
                            候选 {batch.candidateCount} 首 · 已入库 {rows.length} 首
                            {batch.message && `，${batch.message}`}
                          </p>
                          {running && <StopRecommendation refresh={refresh} />}
                          {batch.retryableCount > 0 && (
                            <Button
                              size="small"
                              disabled={generating}
                              onClick={() => {
                                if (retryingRecommendations.current) return
                                retryingRecommendations.current = true
                                setGenerating(true)
                                void act(() => host.retryFailedRecommendations(batch.id)).finally(
                                  () => {
                                    retryingRecommendations.current = false
                                    setGenerating(false)
                                  },
                                )
                              }}
                            >
                              仅重试失败歌曲（{batch.retryableCount}）
                            </Button>
                          )}
                          {batch.state === 'awaiting' && (
                            <>
                              <Button
                                size="small"
                                onClick={() => void act(() => host.answerShortage(batch.id, false))}
                              >
                                保留当前结果
                              </Button>
                              <Button
                                size="small"
                                onClick={() => void act(() => host.answerShortage(batch.id, true))}
                              >
                                扩大到相近歌曲
                              </Button>
                            </>
                          )}
                        </div>
                      ) : (
                        <p role="status">已下载 {downloaded.length} 首</p>
                      )}
                      {details && (
                        <details className="music-failure-details">
                          <summary>查看详情</summary>
                          <p>{details}</p>
                        </details>
                      )}
                    </div>
                  )}
                  {rows.some((r) => r.daily) && (
                    <Button
                      className="music-play-batch"
                      size="small"
                      disabled={!downloaded.length}
                      onClick={() => {
                        setShuffled(null)
                        void act(() => play(downloaded[0], downloaded))
                      }}
                    >
                      播放本次推荐
                    </Button>
                  )}
                </div>
                {batch?.targetCount && batch.candidateCount > 0 ? (
                  <CandidatePane
                    key={batch.id}
                    batch={batch.id}
                    count={batch.candidateCount}
                    saved={rows.length}
                    onPlay={playSearchResult}
                    onAdd={addSearchResult}
                  />
                ) : null}
                {rows.length > 0 ? (
                  <>
                    <div className="music-tools">
                      {!batch?.targetCount && !legacyDaily && (
                        <small>
                          本次 {rows.length} 首 · 已下载 {downloaded.length}/{rows.length}
                        </small>
                      )}
                      {rows.some((r) => r.daily) && (
                        <QuickListenControls
                          status={clipStatus}
                          disabled={!downloaded.length}
                          ready={!!clips.current && !clips.current.pending}
                          favorite={
                            !!state?.localTracks.find(
                              (row) => row.id === clips.current?.ids[clips.current.index],
                            )?.favorite
                          }
                          start={() => void act(() => quickAt(downloaded, 0))}
                          save={() =>
                            void act(async () => {
                              const clip = clips.current
                              if (clip) await host.setFavorite(clip.ids[clip.index], true)
                            })
                          }
                          skip={() => void act(quickNext)}
                          full={() =>
                            void act(async () => {
                              const clip = clips.current
                              if (clip) await play(clip.ids[clip.index], clip.ids, 0, true, [], 0)
                            })
                          }
                        />
                      )}
                      {rows.some((r) => r.status === '待匹配') && (
                        <Button
                          size="small"
                          onClick={() =>
                            void act(() =>
                              forBatches(
                                rows.filter((r) => r.status === '待匹配'),
                                host.match,
                              ),
                            )
                          }
                        >
                          匹配目录
                        </Button>
                      )}
                      {rows.some((row) => ['等候', '下载中'].includes(row.status)) && (
                        <Button
                          size="small"
                          onClick={() =>
                            void act(() =>
                              forBatches(
                                rows.filter((r) => ['等候', '下载中'].includes(r.status)),
                                host.cancelBatch,
                              ),
                            )
                          }
                        >
                          取消本批下载
                        </Button>
                      )}
                      {rows.some((r) => !r.daily) && (
                        <Button
                          size="small"
                          appearance="subtle"
                          disabled={!selected.length}
                          icon={<FolderPlus size={15} />}
                          onClick={() =>
                            void act(() =>
                              forBatches(
                                selected.filter((r) => !r.daily),
                                host.keep,
                              ),
                            )
                          }
                        >
                          保留所选（{selected.length}）
                        </Button>
                      )}
                    </div>
                    {rows.some((row) => row.localId) && (
                      <Button
                        appearance="subtle"
                        size="small"
                        onClick={() => setMoveSelection(moveSelection ? null : [])}
                      >
                        {moveSelection ? '结束多选' : '多选'}
                      </Button>
                    )}
                    <ol>
                      {rows.map((r) => {
                        const version = r.candidates.find((t) => t.id === r.track)
                        return (
                          <TrackMenu
                            key={r.id}
                            moveIds={moveIds}
                            localId={r.localId}
                            queueable={playable(r)}
                            onQueue={(next) => onQueue(r.localId ?? r.id, next)}
                            onDismiss={() => void act(() => host.dismissRecommendation(r.id))}
                            dismissed={r.notInterested}
                          >
                            <li
                              data-active={(r.localId ?? r.id) === active?.id}
                              {...songRow(() => {
                                if (playable(r)) void act(() => startTrack(r.localId ?? r.id))
                                else if (r.online) void act(() => audition(r))
                              })}
                            >
                              {moveSelection && r.localId && (
                                <Checkbox
                                  aria-label={'选择' + r.title}
                                  checked={moveSelection.includes(r.localId)}
                                  onChange={(_, data) => {
                                    const id = r.localId
                                    if (!id) return
                                    setMoveSelection((prev) =>
                                      data.checked
                                        ? [...(prev ?? []), id]
                                        : (prev ?? []).filter((track) => track !== id),
                                    )
                                  }}
                                />
                              )}
                              <div
                                className="music-track-icon"
                                data-cover={!!r.daily}
                                data-playing={(r.localId ?? r.id) === current.current && !paused}
                              >
                                {r.daily && <Cover track id={r.localId ?? undefined} />}
                                {playable(r) ? (
                                  <Button
                                    appearance="subtle"
                                    icon={
                                      (r.localId ?? r.id) === current.current && !paused ? (
                                        <Pause size={16} />
                                      ) : (
                                        <Play size={16} />
                                      )
                                    }
                                    aria-label={
                                      ((r.localId ?? r.id) === current.current && !paused
                                        ? '暂停'
                                        : '试听') + r.title
                                    }
                                    onClick={() => void act(() => startTrack(r.localId ?? r.id))}
                                  />
                                ) : (
                                  <Disc3 size={18} />
                                )}
                              </div>
                              <div className="music-track">
                                <div>
                                  <strong>{r.title}</strong>
                                  <SongCredits song={r} />
                                </div>
                                <p>{r.reason}</p>
                                {!r.daily &&
                                  r.status !== '模型推荐' &&
                                  !(r.daily && r.status === '待重试') && (
                                    <small>
                                      {r.status}
                                      {version?.version && ' · ' + version.version}
                                    </small>
                                  )}
                                {r.online && !playable(r) && (
                                  <Button
                                    size="small"
                                    disabled={resolving}
                                    onClick={() => void act(() => audition(r))}
                                  >
                                    试听在线录音
                                  </Button>
                                )}
                                {online?.row.id === r.id && (
                                  <section className="music-versions" aria-label="选择试听版本">
                                    {online.result.items.map((v) => (
                                      <Button
                                        key={v.key}
                                        size="small"
                                        disabled={resolving}
                                        onClick={() =>
                                          void act(() =>
                                            audition(
                                              r,
                                              v.key,
                                              online.result.quality.includes('320k')
                                                ? '320k'
                                                : online.result.quality[0],
                                              online.queueIds,
                                            ),
                                          )
                                        }
                                      >
                                        {[v.title, v.artist, v.album].filter(Boolean).join(' · ')} ·
                                        试听
                                      </Button>
                                    ))}
                                    <Button
                                      size="small"
                                      onClick={() => {
                                        if (resolving) void host.lxCancel()
                                        setOnline(undefined)
                                      }}
                                    >
                                      取消
                                    </Button>
                                  </section>
                                )}
                                {r.status === '待选版本' && (
                                  <div className="music-versions">
                                    {r.candidates.map((t) => (
                                      <Button
                                        key={t.id}
                                        size="small"
                                        onClick={() => void act(() => host.choose(r.id, t.id))}
                                      >
                                        {t.album} · {t.version}
                                      </Button>
                                    ))}
                                  </div>
                                )}
                                {['等候', '下载中'].includes(r.status) && (
                                  <Button
                                    size="small"
                                    onClick={() => void act(() => host.cancel(r.id))}
                                  >
                                    取消
                                  </Button>
                                )}
                                {!r.online &&
                                  ['已过期', '文件缺失', '已取消', '中断', '下载失败'].includes(
                                    r.status,
                                  ) && (
                                    <Button
                                      size="small"
                                      onClick={() => void act(() => host.retry(r.id))}
                                    >
                                      重新获取
                                    </Button>
                                  )}
                              </div>
                              {r.daily && <small className="daily-row-state">{r.status}</small>}
                              {!r.daily && playable(r) && (
                                <Checkbox
                                  aria-label="保留"
                                  title={'保留' + r.title}
                                  checked={!!r.checked}
                                  onChange={(_, v) =>
                                    void act(() => host.checked(r.id, v.checked === true))
                                  }
                                />
                              )}
                            </li>
                          </TrackMenu>
                        )
                      })}
                    </ol>
                  </>
                ) : batch?.candidateCount ? null : (
                  <div className="music-empty">
                    <ListMusic size={24} />
                    <p>
                      {running
                        ? '正在查找可下载的新歌…'
                        : state?.batches.length
                          ? '本次尚无新歌入库'
                          : '生成后，这里会显示本次推荐'}
                    </p>
                  </div>
                )}
              </section>
            </DiscoveryView>
          </div>
        )}
      </main>
      {catalog.locations.length > 0 && (
        <main className="music-scroll" ref={catalog.layout}>
          {catalog.locations.map((location, index) => (
            <div
              key={JSON.stringify([index, location])}
              hidden={index !== catalog.locations.length - 1}
            >
              <LibraryCatalogPage
                location={location}
                local={state?.localTracks ?? []}
                songs={state?.onlineTracks ?? []}
                play={(id, ids) => void act(() => playOrdered(id, ids))}
                actions={{ play: playSearchResult }}
                back={catalog.catalogBack}
                open={catalog.openCatalog}
              />
            </div>
          ))}
        </main>
      )}
      <footer className="music-player">
        <div className="music-transport">
          <button
            type="button"
            className="music-disc music-cover-button"
            data-guide-anchor="playback"
            aria-label="打开歌词页"
            title="打开歌词页"
            onClick={openPlayer}
          >
            <Cover revision={state?.albumRevision} id={coverId} track />
          </button>
          <div className="music-heading">
            <div className="music-title-row">
              <strong>{active?.title ?? '尚未播放'}</strong>
              {favoriteButton}
            </div>
            <small>{active ? <SongCredits song={active} /> : '试听播放器'}</small>
          </div>
          <Button
            appearance="subtle"
            size="small"
            className="music-order"
            aria-label={`当前${modeName}，切换为${nextModeName}`}
            title={`当前${modeName}，切换为${nextModeName}`}
            icon={
              shuffled ? (
                <Shuffle size={17} />
              ) : repeatOne ? (
                <Repeat1 size={17} />
              ) : (
                <ListOrdered size={17} />
              )
            }
            onClick={() => {
              fading.current?.()
              void host.setRepeatOne(!!shuffled).catch((e) => setError(String(e)))
              setRepeatOne(!!shuffled)
              setShuffled(
                !shuffled && !repeatOne
                  ? shuffleQueue(queue.length ? queue : visibleQueue, now)
                  : null,
              )
            }}
          >
            {presentation !== 'bar' && <span>{modeName}</span>}
          </Button>
          <Button
            size="small"
            appearance="subtle"
            aria-label={lyricsLocked ? '解锁桌面歌词' : '桌面歌词'}
            title={lyricsLocked ? '解锁桌面歌词，恢复拖动' : '桌面歌词'}
            icon={
              <span className="music-lyric-glyph" aria-hidden="true">
                词
              </span>
            }
            aria-pressed={lyricsOpen}
            onClick={() =>
              void act(async () => {
                if (lyricsLocked) {
                  await host.unlockLyrics()
                  return
                }
                await host.showLyrics(!lyricsOpen)
                setLyricsOpen(!lyricsOpen)
              })
            }
          >
            {lyricsLocked && '解锁'}
          </Button>
          <PlaybackQueue
            onOpen={
              presentation === 'bar'
                ? () => void act(() => window.musicWindow.present('full'))
                : undefined
            }
            play={(id, occurrence) =>
              void act(() =>
                occurrence === undefined
                  ? play(id, queue, state?.queueOccurrence, false, state?.pendingAlbum)
                  : navigateAt(occurrenceIndex(order, id, occurrence)),
              )
            }
            active={active}
            tracks={trackById}
            items={state?.items}
            order={order}
            index={index}
            navigable={navigable}
          />

          <Button
            appearance="subtle"
            aria-label="上一首"
            title="上一首"
            icon={<SkipBack size={17} />}
            disabled={preceding < 0}
            onClick={() => {
              if (preceding >= 0) void act(() => navigateAt(preceding))
            }}
          />
          <Button
            appearance="primary"
            shape="circular"
            disabled={!primary}
            aria-label={paused && !clips.current?.pending ? resumeLabel : '暂停'}
            title={paused && !clips.current?.pending ? resumeLabel : '暂停'}
            icon={paused && !clips.current?.pending ? <Play size={16} /> : <Pause size={16} />}
            onClick={togglePlayback}
          />
          <Button
            appearance="subtle"
            aria-label="下一首"
            title="下一首"
            icon={<SkipForward size={17} />}
            disabled={!canNext}
            onClick={() => void act(next)}
          />
          <Button
            appearance="subtle"
            aria-label={localMode ? '停止播放' : '结束试听并清理缓存'}
            title={localMode ? '停止播放' : '结束试听并清理缓存'}
            icon={<Square size={14} />}
            disabled={
              !resolving &&
              !clips.current?.pending &&
              (localMode ? !current.current && !pausedOnline.current : !state?.items.some(playable))
            }
            onClick={() => void act(() => end(!localMode))}
          />
          {presentation === 'bar' && help}
          {presentation === 'bar' && (
            <Button
              appearance="subtle"
              size="small"
              className="music-expand"
              aria-label="展开 Music"
              title="展开 Music"
              icon={<PanelTopOpen size={17} />}
              onClick={() => void act(() => window.musicWindow.present('full'))}
            />
          )}
        </div>
        <div className="music-seek">
          <span>{clock(elapsed)}</span>
          <Slider
            aria-label="播放进度"
            min={0}
            max={duration || 1}
            step={0.1}
            value={elapsed}
            disabled={!current.current}
            onChange={(_, d) => {
              if (audio.current) audio.current.currentTime = d.value
            }}
          />
          <span>{clock(duration)}</span>
          {state && (
            <VolumeControls
              compact={presentation === 'bar'}
              stepRef={volumeStep}
              initial={state.prefs}
              audio={audio}
              onError={setError}
            />
          )}
        </div>
        <audio
          ref={audio}
          preload="metadata"
          onPlaying={(e) => {
            if (
              requested.current.src === e.currentTarget.currentSrc &&
              requested.current.seq === epoch.current
            ) {
              setPlayError(undefined)
            }
          }}
          onPlay={() => setPaused(false)}
          onPause={() => setPaused(true)}
          onTimeUpdate={(e) => {
            setTime(e.currentTarget.currentTime)
            const clip = clips.current
            if (
              clip &&
              !clip.pending &&
              !e.currentTarget.paused &&
              current.current === clip.ids[clip.index] &&
              e.currentTarget.currentTime >= clip.until
            )
              void act(quickNext)
            else if (!clip) void blend(e.currentTarget)
            if (current.current)
              void host.progress(
                current.current,
                e.currentTarget.currentTime,
                e.currentTarget.duration,
              )
          }}
          onError={(e) => {
            if (!current.current) return
            const src = e.currentTarget.currentSrc
            const attempt = requested.current
            if (
              !src ||
              src !== e.currentTarget.src ||
              src !== attempt.src ||
              attempt.id !== current.current ||
              attempt.seq !== epoch.current
            )
              return
            if (
              current.current.startsWith('online-recording-') &&
              src.startsWith('fitbay-audio:')
            ) {
              void recoverOnline(current.current, src).catch(() => {})
              return
            }
            setPlayError({
              id: attempt.id,
              online: attempt.id.startsWith('online-recording-'),
              reason: e.currentTarget.error?.code === 2 ? 'network' : 'decode',
            })
            if (src.startsWith('fitbay-audio:')) {
              const id = current.current
              current.current = ''
              setLoadedId('')
              void (
                e.currentTarget.error?.code === 4 || e.currentTarget.readyState === 0
                  ? host.mediaFailed(id, src)
                  : host.release(src)
              )
                .then(refresh)
                .catch(() => {})
            }
          }}
          onEnded={() => void act(finishTrack)}
        >
          <track kind="captions" />
        </audio>
        {onlineFailure && (
          <div role="status">
            <span>
              {trackById.get(onlineFailure.id)?.title} ·{' '}
              {playbackReason(onlineFailure.message, language, true)}
            </span>
            {onlineFailure.choices.map((choice) => (
              <button
                type="button"
                key={choice.key}
                onClick={() =>
                  void act(async () => {
                    await host.choosePlaybackVersion(onlineFailure.id, choice.key)
                    await play(
                      onlineFailure.id,
                      onlineFailure.ids,
                      onlineFailure.occurrence,
                      true,
                      [],
                      0,
                      true,
                    )
                    setOnlineFailure(undefined)
                  })
                }
              >
                {language === 'en' ? 'Play ' : '播放'}
                {choice.title} · {choice.artist} · {choice.source}
                {choice.duration > 0 && ` · ${formatTime(choice.duration)}`}
              </button>
            ))}
            <button type="button" onClick={() => setOnlineFailure(undefined)}>
              {language === 'en' ? 'Dismiss' : '关闭播放提示'}
            </button>
          </div>
        )}
        <p role="status">
          {playError
            ? [
                trackById.get(playError.id)?.title ??
                  state?.items.find((r) => r.id === playError.id)?.title,
                playbackReason(playError.reason, language, playError.online),
              ]
                .filter(Boolean)
                .join(' · ')
            : userMessage(error, language)}
        </p>
      </footer>
    </ComponentTheme>
  )
  return (
    <MoveTrackContext.Provider
      value={(ids) =>
        void act(async () => {
          const result = await host.moveLocalTracks(ids)
          if (result) {
            setError(
              language === 'en'
                ? `Moved ${result.moved}, skipped ${result.skipped}, failed ${result.failed}`
                : `已移动 ${result.moved} 首，跳过 ${result.skipped} 首，失败 ${result.failed} 首` +
                    (result.reason ? ' · ' + result.reason : ''),
            )
          }
        })
      }
    >
      <RevealTrackContext.Provider value={(id) => void act(() => host.revealTrack(id))}>
        <RowPlayback.Provider value={{ id: now, paused, toggle: togglePlayback }}>
          <RecordingLists.Provider value={state?.playlists.filter((list) => !list.system) ?? []}>
            <MusicLanguage.Provider value={language}>
              <SongCatalog.Provider value={catalog.openCatalog}>{content}</SongCatalog.Provider>
            </MusicLanguage.Provider>
          </RecordingLists.Provider>
        </RowPlayback.Provider>
      </RevealTrackContext.Provider>
    </MoveTrackContext.Provider>
  )
}
const root = document.getElementById('root')
if (root) createRoot(root).render(<Music />)
