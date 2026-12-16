import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { elements, loadScreen, mount } from './native-host.mjs'
import { fixture } from './sqlite-fixture.mjs'

export default 'Icon'
export const Pressable = 'Pressable',
  ActivityIndicator = 'ActivityIndicator',
  Text = 'Text',
  View = 'View',
  TextInput = 'TextInput',
  KeyboardAvoidingView = 'KeyboardAvoidingView',
  ScrollView = 'ScrollView',
  StatusBar = 'StatusBar',
  Modal = 'Modal',
  VirtualizedList = 'VirtualizedList',
  FlatList = 'FlatList',
  SafeAreaProvider = 'SafeAreaProvider',
  SafeAreaView = 'SafeAreaView',
  SQLiteProvider = 'SQLiteProvider',
  LanSync = 'LanSync',
  Player = 'Player'
export const StyleSheet = { create: (styles) => styles, hairlineWidth: 1 }
export const Platform = { OS: 'android' }
export const Alert = { alert: () => assert.fail('unexpected system alert') }
export const listenForPairs = () => () => {}
let store, Music, picker
export const useSQLiteContext = () => store
export const pickAudio = (...args) => picker(...args)
export const pickList = async () => null

test.before(async () => {
  const app = await loadScreen('App', import.meta.url, [
    'react-native',
    'react-native-safe-area-context',
    'expo-sqlite',
    './imports',
    './Player',
    './LanSync',
  ])
  Music = elements(app.default()).find((el) => el.type === SQLiteProvider).props.children.type
})

function screen(t) {
  const data = fixture()
  store = data.store
  picker = async () => null
  t.after(() => data.db.close())
  return { library: data.library, render: mount(t, Music) }
}

function text(node) {
  if (Array.isArray(node)) return node.map(text).join('')
  if (node?.props) return node.props.visible === false ? '' : text(node.props.children)
  return typeof node === 'string' || typeof node === 'number' ? String(node) : ''
}

function press(node, label) {
  const target = elements(node).find(
    (el) => el.type === Pressable && (el.props.accessibilityLabel ?? text(el)) === label,
  )
  assert.ok(target && !target.props.disabled, `${label} should be available`)
  target.props.onPress()
}

const find = (node, type) => elements(node).find((el) => el.type === type)?.props

function startAudio(render) {
  press(render(), '导入')
  const modal = find(render(), Modal)
  assert.equal(modal.visible, true)
  const audio = elements(modal.children).find(
    (el) => el.type === Pressable && text(el).startsWith('选择音频'),
  )
  audio.props.onPress()
}

test('an in-flight import exposes cancel, keeps completed songs visible and unlocks retry', async (t) => {
  const { render } = screen(t)
  const pending = Promise.withResolvers()
  picker = async (library, report, signal) => {
    library.saveFile({ key: 'track', title: '通勤', ext: 'mp3', size: 42 })
    report('校验音频 2 / 3')
    await pending.promise
    return signal?.aborted ? '已取消，导入 1 首' : '导入 3 首'
  }
  startAudio(render)
  assert.match(text(render()), /2 \/ 3/)
  press(render(), '取消导入')
  pending.resolve()
  await tick()
  assert.match(text(render()), /已取消/)
  assert.equal(find(render(), VirtualizedList).data.count, 1)
  press(render(), '导入')
  assert.equal(find(render(), Modal).visible, true)
})

test('the end of a background import leaves a newly opened playlist draft intact', async (t) => {
  const { render } = screen(t)
  const pending = Promise.withResolvers()
  picker = () => pending.promise
  startAudio(render)
  press(render(), '歌单')
  press(render(), '新建歌单')
  find(render(), TextInput).onChangeText('未保存的练习曲')
  pending.resolve('导入 1 首')
  await tick()
  assert.equal(find(render(), Modal).visible, true)
  assert.equal(find(render(), TextInput).value, '未保存的练习曲')
})

function openDesktopList(t, tracks) {
  const { library, render } = screen(t)
  library.importList({ id: 'pc:test', name: '电脑收藏', tracks })
  press(render(), '歌单')
  const lists = find(render(), FlatList)
  const row = lists.renderItem({ item: lists.data[0] })
  row.props.onPress()
  return render
}

test('only a missing song with a file fingerprint can be matched by importing audio', (t) => {
  const render = openDesktopList(t, [
    { id: 'missing', key: null, title: '缺失', artist: '示例' },
    { id: 'pending', key: 'track', title: '待下载', artist: '示例' },
  ])
  const tracks = find(render(), VirtualizedList)
  const row = (index) => tracks.renderItem({ item: tracks.data.at(index) })
  find(row(0), Pressable).onPress()
  assert.equal(find(render(), Modal).visible, false)
  assert.match(text(render()), /电脑.*重新同步/)
  find(row(1), Pressable).onPress()
  assert.equal(find(render(), Modal).visible, true)
  assert.match(text(render()), /选择音频/)
})

test('an empty read-only desktop list directs the listener to update it on the computer', (t) => {
  const render = openDesktopList(t, [])
  const empty = find(render(), VirtualizedList).ListEmptyComponent
  const message = text(empty.type(empty.props))
  assert.match(message, /电脑/)
  assert.doesNotMatch(message, /加号/)
})
