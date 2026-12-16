import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
  VirtualizedList,
} from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { SQLiteProvider, useSQLiteContext } from 'expo-sqlite'
import AudioLines from 'lucide-react-native/icons/audio-lines'
import ChevronLeft from 'lucide-react-native/icons/chevron-left'
import ChevronRight from 'lucide-react-native/icons/chevron-right'
import CirclePlus from 'lucide-react-native/icons/circle-plus'
import FileMusic from 'lucide-react-native/icons/file-music'
import FolderInput from 'lucide-react-native/icons/folder-input'
import ListMusic from 'lucide-react-native/icons/list-music'
import Monitor from 'lucide-react-native/icons/monitor'
import Music2 from 'lucide-react-native/icons/music-2'
import Plus from 'lucide-react-native/icons/plus'
import Smartphone from 'lucide-react-native/icons/smartphone'
import X from 'lucide-react-native/icons/x'
import { openLibrary, type Track } from './library'
import { pickAudio, pickList } from './imports'
import { Player, type Session } from './Player'
import { LanSync, listenForPairs, type Connection } from './LanSync'
import { color, font, radius } from './theme'

type Dialog = 'import' | 'create' | Track | null
type ImportProgress = { message: string; cancel?: () => void }

function Music() {
  const db = useSQLiteContext()
  const library = useMemo(() => openLibrary(db), [db])
  const [catalog, refresh] = useState(() => ({ lists: library.lists(), read: library.view }))
  const [view, setView] = useState('') // '' = library, '*' = lists
  const [dialog, setDialog] = useState<Dialog>(null)
  const [sync, setSync] = useState<{ target: Connection | null } | null>(null)
  const cancelSync = useRef<(() => void) | null>(null)
  const [name, setName] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState<ImportProgress | null>(null)
  const importing = useRef(false)
  const [session, setSession] = useState<Session | null>(() => {
    const saved = library.restore()
    return saved ? { ...saved, start: false, generation: 1 } : null
  })
  const [playing, setPlaying] = useState<Track | null>(null)
  const isLists = view === '*'
  const { lists } = catalog
  const selected = lists.find((v) => v.id === view)
  const local = lists.filter((v) => v.id.startsWith('local:'))
  const songs = useMemo(() => catalog.read(view), [catalog, view])

  const openSync = useCallback((target: Connection | null) => {
    if (importing.current) {
      setNotice('正在导入音乐，请稍后重新扫码')
      return
    }
    setDialog(null)
    setSync((current) => (current?.target ? current : { target }))
  }, [])
  useEffect(() => listenForPairs(openSync), [openSync])

  const syncSaved = useCallback(
    (id?: string) => {
      refresh({ lists: library.lists(), read: library.view })
      if (!id) return
      setSession((current) => (current?.queue.list === id ? null : current))
      setView(id)
      setNotice('已同步电脑歌单')
      setSync(null)
    },
    [library],
  )

  function dismiss() {
    if (sync) cancelSync.current?.()
    else setDialog(null)
  }

  const activate = useCallback(
    (list: string, pos: number, start: boolean) => {
      const queue = library.queue(list, pos)
      if (!queue) {
        setNotice('请先导入歌曲文件')
        return
      }
      setSession((old) => ({ queue, seconds: 0, start, generation: (old?.generation ?? 0) + 1 }))
    },
    [library],
  )

  function go(id: string) {
    setDialog(null)
    setView(id)
    setNotice('')
  }

  function updated(note: string) {
    refresh({ lists: library.lists(), read: library.view })
    setNotice(note)
    setDialog(null)
  }

  async function runImport(kind: 'audio' | 'playlist') {
    if (importing.current) return
    importing.current = true
    setDialog(null)
    setBusy({ message: '正在选择文件' })
    setNotice('')
    try {
      if (kind === 'audio') {
        const controller = new AbortController()
        function cancel() {
          controller.abort()
          setBusy({ message: '正在取消，已导入的歌曲会保留' })
        }
        const note = await pickAudio(
          library,
          (message) => {
            if (!controller.signal.aborted) setBusy({ message, cancel })
          },
          controller.signal,
        )
        if (note) {
          refresh({ lists: library.lists(), read: library.view })
          setNotice(note)
        }
      } else {
        const data = await pickList()
        if (!data) return
        const exists = lists.some((list) => list.id === data.id)
        Alert.alert(
          exists ? '更新电脑歌单？' : '导入电脑歌单？',
          '「' +
            data.name +
            '」共 ' +
            data.tracks.length +
            ' 首。' +
            (exists
              ? '将替换这张电脑歌单的顺序和内容，已保存的音频不受影响。'
              : '未匹配的歌曲可稍后导入音频。'),
          [
            { text: '取消', style: 'cancel' },
            {
              text: exists ? '更新' : '导入',
              onPress: () => {
                try {
                  library.importList(data)
                  if (session?.queue.list === data.id) setSession(null)
                  go(data.id)
                  updated('已按电脑歌单顺序导入')
                } catch {
                  setNotice('无法保存歌单，请检查手机存储空间')
                }
              },
            },
          ],
        )
      }
    } catch {
      setNotice(
        kind === 'audio'
          ? '无法导入，请检查文件与可用空间'
          : '请选择有效的 FitBay JSON 歌单（最多 8 MiB、1 万首）',
      )
    } finally {
      importing.current = false
      setBusy(null)
    }
  }

  function create(target?: Track) {
    if (!name.trim()) return
    try {
      const id = library.createList(name, target)
      go(id)
      updated(target ? '已加入新歌单' : '从曲库点歌曲右侧的加号，加入这张歌单')
    } catch {
      Alert.alert('未能保存，请检查可用空间')
    }
  }

  function open(next: Dialog) {
    setName('')
    setDialog(next)
  }

  function trackRow({ item }: { item: Track }) {
    const active =
      playing?.pos === item.pos && playing.key === item.key && session?.queue.list === view
    const Icon = active ? AudioLines : Music2
    return (
      <View style={[s.row, active && s.active]}>
        <Pressable
          style={s.hit}
          accessibilityRole="button"
          disabled={!!busy && !item.ext}
          accessibilityLabel={
            item.ext
              ? `播放 ${item.title}`
              : item.key
                ? `为 ${item.title} 导入音频`
                : `查看 ${item.title} 缺失原因`
          }
          onPress={() => {
            if (item.ext) activate(view, item.pos, true)
            else if (item.key) open('import')
            else setNotice('电脑歌单缺少文件信息。请在电脑补齐音频后重新同步，或导入新清单。')
          }}
        >
          <View style={[s.tile, active && s.active]}>
            <Icon color={active ? color.accent : color['text-secondary']} size={19} />
          </View>
          <View style={s.meta}>
            <Text numberOfLines={1} style={[s.song, active && s.blue]}>
              {item.title}
            </Text>
            <Text numberOfLines={1} style={s.hint}>
              {item.artist}
            </Text>
          </View>
        </Pressable>
        {item.ext ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={'加入歌单 · ' + item.title}
            onPress={() => open(item)}
            style={s.icon}
          >
            <CirclePlus size={20} color={color['text-secondary']} />
          </Pressable>
        ) : (
          <Text style={s.hint}>{item.key ? '未离线' : '电脑缺失'}</Text>
        )}
      </View>
    )
  }

  const target = typeof dialog === 'object' ? dialog : null
  const title = isLists ? '歌单' : (selected?.name ?? '曲库')
  const note = selected
    ? selected.ready + ' / ' + selected.total + ' 首已离线'
    : isLists
      ? lists.length + ' 张歌单'
      : songs.count + ' 首本地歌曲'

  return (
    <SafeAreaView style={s.screen}>
      <StatusBar barStyle="light-content" />
      <View style={s.top}>
        {selected ? (
          <Pressable
            style={s.icon}
            accessibilityRole="button"
            accessibilityLabel="返回歌单"
            onPress={() => go('*')}
          >
            <ChevronLeft size={24} color={color.text} />
          </Pressable>
        ) : (
          <View style={s.logo}>
            <AudioLines color={color.accent} size={22} />
          </View>
        )}
        <Text style={s.brand}>FitBay Music</Text>
        <Pressable
          style={s.primary}
          accessibilityRole="button"
          disabled={!!busy}
          onPress={() => open('import')}
        >
          <Plus color={color['on-accent']} size={17} />
          <Text style={s.primaryText}>导入</Text>
        </Pressable>
      </View>
      <View style={s.tabs}>
        {['曲库', '歌单'].map((label, i) => {
          const chosen = i === Number(!!view)
          return (
            <Pressable
              key={label}
              accessibilityRole="tab"
              accessibilityState={{ selected: chosen }}
              onPress={() => go(i ? '*' : '')}
              style={[s.tab, chosen && s.tabOn]}
            >
              <Text style={[s.label, chosen && s.blue]}>{label}</Text>
            </Pressable>
          )
        })}
      </View>
      <View style={s.heading}>
        <View style={s.meta}>
          <Text numberOfLines={1} style={s.title}>
            {title}
          </Text>
          <Text style={s.hint}>{note}</Text>
        </View>
        {isLists ? (
          <Pressable style={s.action} accessibilityRole="button" onPress={() => open('create')}>
            <Plus size={17} color={color.accent} />
            <Text style={s.blue}>新建歌单</Text>
          </Pressable>
        ) : null}
      </View>
      {busy || notice ? (
        <View style={s.message}>
          {busy ? <ActivityIndicator color={color.accent} /> : null}
          <Text style={[s.hint, s.grow]} accessibilityLiveRegion="polite">
            {busy?.message ?? notice}
          </Text>
          {busy?.cancel ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="取消导入"
              onPress={busy.cancel}
              style={s.action}
            >
              <Text style={s.blue}>取消</Text>
            </Pressable>
          ) : !busy ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭提示"
              onPress={() => setNotice('')}
              style={s.icon}
            >
              <X color={color.text} size={16} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {isLists ? (
        <FlatList
          style={s.grow}
          contentContainerStyle={s.content}
          data={lists}
          keyExtractor={(item) => item.id}
          ListEmptyComponent={
            <Empty title="还没有歌单" note="新建手机歌单，或导入电脑导出的歌单清单。" />
          }
          renderItem={({ item }) => {
            const pc = item.id.startsWith('pc:')
            const Icon = pc ? Monitor : Smartphone
            return (
              <Pressable accessibilityRole="button" onPress={() => go(item.id)} style={s.row}>
                <View style={s.tile}>
                  <Icon size={19} color={color.accent} />
                </View>
                <View style={s.meta}>
                  <Text numberOfLines={1} style={s.song}>
                    {item.name}
                  </Text>
                  <Text style={s.hint}>
                    {pc ? '电脑歌单' : '手机歌单'} · {item.ready}/{item.total} 首已离线
                  </Text>
                </View>
                <ChevronRight color={color['text-muted']} size={19} />
              </Pressable>
            )
          }}
        />
      ) : (
        <VirtualizedList
          key={view}
          style={s.grow}
          contentContainerStyle={s.content}
          data={songs}
          getItem={(data: typeof songs, i: number) => data.at(i)}
          getItemCount={(data: typeof songs) => data.count}
          windowSize={5}
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          keyExtractor={(row) => String(row.pos)}
          renderItem={trackRow}
          ListEmptyComponent={
            <Empty
              title={selected ? '歌单里还没有歌' : '把音乐带在身边'}
              note={
                selected?.id.startsWith('pc:')
                  ? '在电脑添加歌曲后重新同步，或导入更新后的歌单清单。'
                  : selected
                    ? '在曲库轻点加号，可加入手机歌单。'
                    : '点「导入」选择手机里的歌曲，或从电脑同步。'
              }
            />
          }
        />
      )}
      {session ? (
        <Player
          key={session.generation}
          session={session}
          library={library}
          activate={activate}
          select={setPlaying}
        />
      ) : null}
      <Modal
        visible={dialog !== null || sync !== null}
        transparent
        animationType="fade"
        onRequestClose={dismiss}
      >
        <KeyboardAvoidingView
          style={s.overlay}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Pressable style={StyleSheet.absoluteFill} accessibilityLabel="取消" onPress={dismiss} />
          <View style={s.sheet}>
            <View style={s.line}>
              <Text numberOfLines={1} style={[s.grow, s.section]}>
                {sync
                  ? '同步电脑曲库'
                  : dialog === 'import'
                    ? '导入音乐'
                    : (target?.title ?? '新建歌单')}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="关闭"
                style={s.icon}
                onPress={dismiss}
              >
                <X size={20} color={color.text} />
              </Pressable>
            </View>
            {sync ? (
              <LanSync
                library={library}
                connection={sync.target}
                onSaved={syncSaved}
                cancelRef={cancelSync}
                dismiss={() => setSync(null)}
                setConnection={(next) => setSync({ target: next })}
              />
            ) : dialog === 'import' ? (
              <ScrollView style={s.choices} contentContainerStyle={{ gap: 8 }}>
                <Pressable
                  accessibilityRole="button"
                  style={s.option}
                  onPress={() => openSync(null)}
                >
                  <Monitor color={color.accent} size={22} />
                  <View style={s.meta}>
                    <Text style={s.song}>同步电脑曲库</Text>
                    <Text style={s.hint}>在同一网络下配对，预览后选择是否保存音频</Text>
                  </View>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  style={s.option}
                  onPress={() => void runImport('audio')}
                >
                  <FileMusic color={color.accent} size={22} />
                  <View style={s.meta}>
                    <Text style={s.song}>选择音频</Text>
                    <Text style={s.hint}>可多选，保存副本并匹配电脑歌单</Text>
                  </View>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  style={s.option}
                  onPress={() => void runImport('playlist')}
                >
                  <FolderInput color={color.accent} size={22} />
                  <View style={s.meta}>
                    <Text style={s.song}>导入电脑歌单</Text>
                    <Text style={s.hint}>选择 .fitbay.json，歌曲文件另行导入</Text>
                  </View>
                </Pressable>
              </ScrollView>
            ) : (
              <>
                {target ? (
                  <ScrollView style={s.choices} keyboardShouldPersistTaps="handled">
                    {local.map((list) => (
                      <Pressable
                        key={list.id}
                        style={s.option}
                        accessibilityRole="button"
                        onPress={() => {
                          try {
                            library.append(list.id, target)
                            updated('已加入「' + list.name + '」')
                          } catch {
                            Alert.alert('未能加入歌单')
                          }
                        }}
                      >
                        <ListMusic size={20} color={color.accent} />
                        <Text style={[s.song, s.grow]} numberOfLines={1}>
                          加入「{list.name}」
                        </Text>
                      </Pressable>
                    ))}
                    {view.startsWith('local:') ? (
                      <Pressable
                        style={s.option}
                        accessibilityRole="button"
                        onPress={() => {
                          try {
                            library.removeEntry(view, target.pos)
                            if (session?.queue.list === view) setSession(null)
                            updated('已移出歌单，歌曲仍保留在曲库')
                          } catch {
                            Alert.alert('未能移出歌单')
                          }
                        }}
                      >
                        <X size={20} color={color.text} />
                        <Text style={s.label}>移出当前歌单</Text>
                      </Pressable>
                    ) : null}
                  </ScrollView>
                ) : null}
                <TextInput
                  style={s.input}
                  placeholder="新歌单名称"
                  placeholderTextColor={color['text-muted']}
                  maxLength={64}
                  value={name}
                  onChangeText={setName}
                  onSubmitEditing={() => create(target ?? undefined)}
                />
                <Pressable
                  accessibilityRole="button"
                  style={[s.primary, !name.trim() && s.disabled]}
                  disabled={!name.trim()}
                  onPress={() => create(target ?? undefined)}
                >
                  <Text style={s.primaryText}>{target ? '新建并加入' : '创建歌单'}</Text>
                </Pressable>
              </>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  )
}

function Empty({ title, note }: { title: string; note: string }) {
  return (
    <View style={s.empty}>
      <View style={s.art}>
        <ListMusic color={color.accent} size={34} />
      </View>
      <Text style={s.section}>{title}</Text>
      <Text style={s.hint}>{note}</Text>
    </View>
  )
}

export default function App() {
  return (
    <SafeAreaProvider>
      <SQLiteProvider databaseName="fitbay-music.db">
        <Music />
      </SQLiteProvider>
    </SafeAreaProvider>
  )
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.base },
  grow: { flex: 1 },
  content: { paddingHorizontal: 16, paddingBottom: 24, flexGrow: 1 },
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  logo: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color['accent-soft'],
    borderRadius: radius.panel,
  },
  brand: { flex: 1, fontSize: font.heading, fontWeight: '500', color: color.text },
  primary: {
    minHeight: 44,
    paddingHorizontal: 14,
    backgroundColor: color.accent,
    borderRadius: radius.control,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  primaryText: { fontSize: font.body, fontWeight: '500', color: color['on-accent'] },
  tabs: {
    flexDirection: 'row',
    gap: 4,
    padding: 4,
    marginHorizontal: 16,
    borderRadius: radius.panel,
    backgroundColor: color.control,
  },
  tab: {
    minHeight: 44,
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.control,
  },
  tabOn: { backgroundColor: color['accent-soft'] },
  label: { fontSize: font.body, color: color.text },
  blue: { color: color.accent, fontWeight: '500' },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 20, paddingBottom: 14 },
  title: { fontSize: font.title, fontWeight: '500', color: color.text },
  section: { fontSize: font.empty, color: color.text, fontWeight: '500' },
  meta: { flex: 1, gap: 4 },
  hint: { fontSize: font.caption, color: color['text-secondary'], lineHeight: 18 },
  song: { fontSize: font.body, fontWeight: '500', color: color.text, lineHeight: 21 },
  row: {
    minHeight: 64,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: color.stroke,
    paddingLeft: 8,
    paddingRight: 4,
    gap: 12,
    flexDirection: 'row',
    alignItems: 'center',
  },
  hit: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
  active: { backgroundColor: color['accent-soft'], borderRadius: radius.panel },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  tile: {
    width: 40,
    height: 40,
    borderRadius: radius.control,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.control,
  },
  action: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4 },
  message: {
    marginHorizontal: 16,
    minHeight: 44,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: color.glass,
    borderRadius: radius.panel,
    borderWidth: 1,
    borderColor: color.stroke,
  },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: 28, gap: 10 },
  art: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 68,
    height: 68,
    borderRadius: radius.dialog,
    backgroundColor: color['accent-soft'],
    marginBottom: 6,
  },
  overlay: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.scrim,
    padding: 20,
  },
  sheet: {
    width: '100%',
    maxWidth: 440,
    maxHeight: '90%',
    backgroundColor: color['solid-surface'],
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: color.stroke,
    borderRadius: radius.dialog,
  },
  line: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  option: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: color.control,
    padding: 12,
    borderRadius: radius.control,
    marginVertical: 2,
  },
  choices: { flexGrow: 0 },
  input: {
    backgroundColor: color.control,
    color: color.text,
    borderWidth: 1,
    borderColor: color.stroke,
    minHeight: 46,
    fontSize: font.body,
    borderRadius: radius.control,
    paddingHorizontal: 12,
  },
  disabled: { opacity: 0.45 },
})
