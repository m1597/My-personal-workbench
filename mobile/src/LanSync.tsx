import { useEffect, useImperativeHandle, useMemo, useState, type Ref } from 'react'
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { createLanClient, type LanClient, type LanManifest } from './lan'
import { expoLanCrypto } from './lan-crypto'
import { planSync, syncMusic } from './imports'
import type { Library } from './library'
import { color, font, radius } from './theme'

export type Connection = { host: string; client: LanClient }
export function parseConnection(raw: string): Connection | null {
  try {
    const link = raw.trim()
    const client = createLanClient(link, expoLanCrypto)
    const host = /[?&]host=([\d.]+)&/.exec(link)?.[1]
    return host ? { host, client } : null
  } catch {
    return null
  }
}

export function listenForPairs(show: (target: Connection | null) => void) {
  let active = true,
    received = false
  function visit(url: string | null | undefined) {
    if (!active || !url?.startsWith('fitbaymusic://pair')) return
    received = true
    show(parseConnection(url))
  }
  const subscription = Linking.addEventListener('url', ({ url }) => visit(url))
  void Linking.getInitialURL()
    .then((url) => {
      if (!received) visit(url)
    })
    .catch(() => {})
  return () => {
    active = false
    subscription.remove()
  }
}

type Preview = {
  name: string
  total: number
  missing: number
  count: number
  bytes: number
  replace: boolean
  namesake: boolean
}
type State = { progress?: string; pairing?: boolean; preview?: Preview; error?: string }
type Saved = (id?: string) => void

function waitForPoll(signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    function finish() {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, 2000)
    signal.addEventListener('abort', finish)
  })
}

export function createSyncSession(
  library: Library,
  client: LanClient,
  notify: (state: State) => void,
  onSaved: Saved,
) {
  let active: AbortController | undefined
  let data: LanManifest | undefined
  let done = false
  async function run(offline?: boolean) {
    if (done || active || Boolean(data) !== (offline !== undefined)) return
    const controller = new AbortController()
    active = controller
    const { signal } = controller
    let timeout: ReturnType<typeof setTimeout> | undefined
    let timedOut = false
    try {
      if (data && offline !== undefined) {
        notify({ progress: offline ? '正在离线保存' : '正在更新歌单' })
        await syncMusic(library, client, data, offline, signal, (progress) => {
          if (!signal.aborted) notify({ progress })
        })
        done = true
        onSaved(data.playlist.id)
        return
      }
      notify({ progress: '请在电脑上核对配对码，确认一致后允许连接。', pairing: true })
      timeout = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, 120000)
      while (!signal.aborted) {
        const status = await client.pair(signal)
        if (signal.aborted) break
        if (status === 'denied') {
          notify({ error: '电脑未允许配对。请确认分享对象，或在电脑上重新开启分享。' })
          return
        }
        if (status === 'ready') break
        await waitForPoll(signal)
      }
      clearTimeout(timeout)
      if (signal.aborted) throw Error()
      notify({ progress: '正在读取电脑歌单' })
      const manifest = await client.manifest(signal)
      if (signal.aborted) throw Error()
      notify({ progress: '正在核对手机已有的音频' })
      const plan = await planSync(library, manifest, signal)
      if (signal.aborted) throw Error()
      const { playlist } = manifest
      const lists = library.lists()
      data = manifest
      notify({
        preview: {
          name: playlist.name,
          total: playlist.tracks.length,
          missing: playlist.tracks.filter((item) => !item.key).length,
          count: plan.files.length,
          bytes: plan.bytes,
          replace: lists.some((list) => list.id === playlist.id),
          namesake: lists.some((list) => list.id !== playlist.id && list.name === playlist.name),
        },
      })
    } catch (error) {
      data = undefined
      if (offline !== undefined) onSaved()
      const message = timedOut
        ? '等待电脑确认超时，请重试。'
        : signal.aborted
          ? '已取消同步，已保存的音频会保留。'
          : error instanceof Error && error.message === '手机空间不足，可选择只同步歌单'
            ? '手机空间不足，请重试并选择只更新歌单。'
            : '同步未完成。请检查同一网络、电脑分享状态和手机可用空间，再重试。'
      notify({ error: message })
    } finally {
      clearTimeout(timeout)
      active = undefined
    }
  }
  return {
    run,
    cancel() {
      active?.abort()
    },
    get busy() {
      return Boolean(active)
    },
  }
}

function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 ** 2) return (bytes / 1024).toFixed(1) + ' KiB'
  if (bytes < 1024 ** 3) return (bytes / 1024 ** 2).toFixed(1) + ' MiB'
  return (bytes / 1024 ** 3).toFixed(2) + ' GiB'
}

function Action({
  title,
  press,
  primary = false,
}: {
  title: string
  press: () => void
  primary?: boolean
}) {
  return (
    <Pressable accessibilityRole="button" style={[s.action, primary && s.primary]} onPress={press}>
      <Text style={[s.text, primary && s.primaryText]}>{title}</Text>
    </Pressable>
  )
}

type Props = {
  library: Library
  connection: Connection | null
  setConnection: (next: Connection | null) => void
  onSaved: Saved
  dismiss: () => void
  cancelRef: Ref<() => void>
}
export function LanSync({
  library,
  connection,
  setConnection,
  onSaved,
  dismiss,
  cancelRef,
}: Props) {
  const [invalid, setInvalid] = useState(false)
  const [state, notify] = useState<State>({})
  const session = useMemo(
    () => (connection ? createSyncSession(library, connection.client, notify, onSaved) : null),
    [library, connection, onSaved],
  )
  useEffect(() => () => session?.cancel(), [session])
  function cancel() {
    if (session?.busy) session.cancel()
    else dismiss()
  }
  useImperativeHandle(cancelRef, () => cancel)
  const { preview, progress, error } = state
  const code = connection?.client.code
  return (
    <ScrollView style={s.scroll} contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
      {!connection || !session ? (
        <>
          <Text style={s.text}>手机和电脑连到同一网络，在电脑 Music 开启分享。</Text>
          <Text style={s.hint}>用系统相机扫描二维码，或在下方粘贴完整配对链接。</Text>
          <TextInput
            style={s.input}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            importantForAutofill="no"
            placeholder="粘贴配对链接"
            placeholderTextColor={color['text-muted']}
            accessibilityLabel="配对链接"
            maxLength={256}
            onChangeText={(text) => {
              const target = parseConnection(text)
              setInvalid(Boolean(text && !target))
              if (target) setConnection(target)
            }}
          />
          {invalid ? (
            <Text accessibilityRole="alert" style={s.hint}>
              链接无效，请从电脑重新复制完整链接。
            </Text>
          ) : null}
        </>
      ) : (
        <>
          <Text style={s.hint}>电脑地址　{connection.host}</Text>
          {progress ? (
            <>
              {state.pairing ? (
                <View style={s.codeBox}>
                  <Text style={s.hint}>配对码</Text>
                  <Text style={s.code} accessibilityLabel={'配对码 ' + code?.split('').join(' ')}>
                    {code}
                  </Text>
                </View>
              ) : null}
              <View style={s.progress}>
                <ActivityIndicator color={color.accent} />
                <Text accessibilityLiveRegion="polite" style={[s.text, s.flex]}>
                  {progress}
                </Text>
              </View>
              <Action title="取消同步" press={cancel} />
            </>
          ) : preview ? (
            <>
              <Text style={s.heading} numberOfLines={3}>
                {preview.name}
              </Text>
              <Text style={s.text}>
                共 {preview.total} 首 · 电脑缺少音频 {preview.missing} 首
              </Text>
              <Text style={s.hint}>
                待传输 {preview.count} 个音频文件 · {size(preview.bytes)}
              </Text>
              {preview.replace ? (
                <Text style={s.hint}>
                  将替换手机上这张电脑歌单的内容和顺序，已保存的音频会保留。
                </Text>
              ) : preview.namesake ? (
                <Text style={s.hint}>手机已有同名歌单，本次将另存一张。</Text>
              ) : null}
              <Action title="只更新歌单" primary press={() => void session.run(false)} />
              {preview.count ? (
                <Action title="更新歌单并离线保存" press={() => void session.run(true)} />
              ) : null}
            </>
          ) : (
            <>
              <Text style={s.text}>确认是你的电脑后再连接。预览歌单时不会下载音频。</Text>
              {error ? (
                <Text accessibilityRole="alert" style={s.hint}>
                  {error}
                </Text>
              ) : null}
              <Action
                title={error ? '重试连接' : '连接电脑'}
                primary
                press={() => void session.run()}
              />
              <Action
                title="更换配对链接"
                press={() => {
                  notify({})
                  setConnection(null)
                  setInvalid(false)
                }}
              />
            </>
          )}
        </>
      )}
    </ScrollView>
  )
}
const s = StyleSheet.create({
  scroll: { flexGrow: 0 },
  body: { gap: 12, paddingBottom: 2 },
  text: { color: color.text, fontSize: font.body, lineHeight: 21 },
  heading: { color: color.text, fontSize: font.heading, fontWeight: '500' },
  hint: { color: color['text-secondary'], fontSize: font.control, lineHeight: 20 },
  input: {
    backgroundColor: color.control,
    color: color.text,
    fontSize: font.body,
    borderWidth: 1,
    borderColor: color.stroke,
    borderRadius: radius.control,
    minHeight: 46,
    paddingHorizontal: 12,
  },
  action: {
    minHeight: 46,
    padding: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.control,
    borderRadius: radius.control,
  },
  primary: { backgroundColor: color.accent },
  primaryText: { fontWeight: '500', color: color['on-accent'] },
  codeBox: {
    backgroundColor: color['accent-soft'],
    alignItems: 'center',
    padding: 14,
    gap: 4,
    borderRadius: radius.panel,
  },
  code: {
    color: color.accent,
    fontSize: font.title,
    fontVariant: ['tabular-nums'],
    letterSpacing: 5,
  },
  progress: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  flex: { flex: 1 },
})
