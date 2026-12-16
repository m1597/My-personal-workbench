import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { elements, loadScreen, mount } from './native-host.mjs'
import { fixture } from './sqlite-fixture.mjs'

export default 'Icon'
export const Pressable = 'Pressable',
  Text = 'Text',
  View = 'View'
let appStateChanged
export const AppState = {
  addEventListener(_event, listener) {
    appStateChanged = listener
    return {
      remove() {
        appStateChanged = undefined
      },
    }
  },
}
export const StyleSheet = { create: (styles) => styles }
export const audioUri = (row) => `file:///test/${row.key}.mp3`
export async function setAudioModeAsync() {}
let native
export const useAudioPlaylist = () => native
export const useAudioPlaylistStatus = () => ({ ...native })

let Player
test.before(async () => {
  const screen = await loadScreen('Player', import.meta.url, [
    'react-native',
    'expo-audio',
    '@react-native-community/slider',
    './imports',
  ])
  Player = screen.Player
})

function control(render, name) {
  const match = elements(render()).find((el) => el.props.accessibilityLabel === name)
  assert.ok(match && !match.props.disabled, `${name} should be available`)
  return match.props
}

async function player(t, start = false, title = '', pos = 30) {
  const { db, library } = fixture()
  t.after(() => db.close())
  for (const key of ['0', '1']) library.saveFile({ key, title: '录音', ext: 'mp3', size: 17 })
  // The 12-track window at position 30 spans 24…46. Odd positions are missing.
  library.importList({
    id: 'pc:test',
    name: '试听',
    tracks: Array.from({ length: 51 }, (_, i) => ({
      id: String(i),
      title: title || `录音${(i - 24) / 2}`,
      artist: '示例',
      key: i % 2 ? null : String((i / 2) % 2),
    })),
  })
  const queue = library.queue('pc:test', pos)
  const activations = [],
    saved = [],
    lockScreen = []
  native = {
    currentIndex: 0,
    currentTime: 0,
    duration: 240,
    playing: false,
    isLoaded: true,
    isBuffering: false,
    didJustFinish: false,
    skipTo(index) {
      this.currentIndex = index
    },
    play() {
      this.playing = true
    },
    pause() {
      this.playing = false
    },
    async seekTo(value) {
      this.currentTime = value
    },
    next() {
      this.currentIndex++
    },
    previous() {
      this.currentIndex--
    },
    setActiveForLockScreen(_active, metadata) {
      lockScreen.push(metadata)
    },
    updateLockScreenMetadata(metadata) {
      lockScreen.push(metadata)
    },
  }
  const remember = library.remember
  library.remember = (list, row, seconds) => {
    remember(list, row, seconds)
    saved.push([list, row.pos, seconds])
  }
  const render = mount(t, Player, {
    session: { queue, seconds: 0, start, generation: 1 },
    library,
    activate: (list, pos, play) => activations.push([list, pos, play]),
    select() {},
  })
  render()
  await tick()
  render()
  return { render, activations, saved, library, lockScreen }
}

for (const [index, position] of [
  [0, 24],
  [11, 46],
]) {
  for (const playing of [false, true]) {
    test(`rolling to native index ${index} keeps playing=${playing} and the selected occurrence`, async (t) => {
      const { render, activations } = await player(t, playing)
      native.currentIndex = index
      render()
      render()
      assert.deepEqual(activations, [['pc:test', position, playing]])
    })
  }
}

test('a paused seek within the same ten-second interval becomes the next resume position', async (t) => {
  const { render, saved } = await player(t)
  control(render, '播放进度').onSlidingComplete(7.5)
  await tick()
  render()
  assert.deepEqual(saved.at(-1), ['pc:test', 30, 7.5])
})

test('a drag begun on a different track cannot seek the next track', async (t) => {
  const { render, saved } = await player(t)
  const slider = control(render, '播放进度')
  slider.onSlidingStart?.()
  slider.onValueChange(88)
  native.currentIndex = 4
  render()
  control(render, '播放进度').onSlidingComplete(88)
  await tick()
  render()
  assert.deepEqual(saved.at(-1), ['pc:test', 32, 0])
})

test('pause during buffering respects the play intent displayed by Android', async (t) => {
  const { render } = await player(t, true)
  // ExoPlayer.isPlaying drops while buffering, but the playlist status retains play intent.
  native.isBuffering = true
  native.isLoaded = false
  const pause = control(render, '暂停')
  native.playing = false
  pause.onPress()
  assert.equal(native.playing, false)
})

test('an Android decode failure offers an immediate retry and never prints a native file path', async (t) => {
  const { render, activations } = await player(t, true)
  native.isLoaded = false
  native.playing = false
  native.error = { message: '/private/audio.mp3', code: 3003 }
  render()
  const retry = control(render, '重试播放')
  assert.ok(!JSON.stringify(render()).includes('/private/audio.mp3'))
  retry.onPress()
  assert.deepEqual(activations, [['pc:test', 30, true]])
})

test('a stalled 512-character title cannot cover the queue and a late load clears the alert', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render } = await player(t, true, '长'.repeat(512))
  native.isLoaded = false
  render()
  t.mock.timers.tick(8000)
  const alert = () => elements(render()).find((el) => el.props.accessibilityRole === 'alert')
  const message = alert()
  assert.ok(message)
  assert.ok(message.props.children.length < 50, 'keep the error separate from the title')
  native.isLoaded = true
  render()
  assert.equal(alert(), undefined)
})

test('a failed track can be skipped even when the native queue cannot decode any more', async (t) => {
  const { render, activations } = await player(t, true)
  native.isLoaded = false
  native.playing = false
  native.error = { message: 'decode failed', code: 3003 }
  render()
  control(render, '下一首').onPress()
  assert.deepEqual(activations, [['pc:test', 32, true]])
})

test('a buffering transition at a queue boundary waits for the settled playback state', async (t) => {
  const { render, activations } = await player(t, true)
  Object.assign(native, { currentIndex: 11, isLoaded: false, playing: false, isBuffering: true })
  render()
  assert.deepEqual(activations, [])
  Object.assign(native, { isLoaded: true, playing: true, isBuffering: false })
  render()
  assert.deepEqual(activations, [['pc:test', 46, true]])
})

for (const [index, label, adjacent] of [
  [0, '上一首', 22],
  [11, '下一首', 48],
]) {
  for (const reason of ['timeout', 'decode']) {
    for (const playing of [false, true]) {
      test(`${reason} on index ${index}: ${label} leaves the window once, playing=${playing}`, async (t) => {
        t.mock.timers.enable({ apis: ['setTimeout'] })
        const { render, activations } = await player(t, playing)
        Object.assign(native, {
          currentIndex: index,
          isLoaded: false,
          isBuffering: reason === 'timeout',
          playing: false,
          error: reason === 'decode' ? { code: 3003 } : null,
        })
        render()
        if (reason === 'timeout') t.mock.timers.tick(8000)
        control(render, '重试播放')
        assert.deepEqual(activations, [], 'never automatically replay a failed track')
        const skip = control(render, label)
        skip.onPress()
        skip.onPress()
        // A late recovery of this player must not overwrite the requested song.
        Object.assign(native, { isLoaded: true, isBuffering: false, error: null })
        render()
        render()
        assert.deepEqual(activations, [['pc:test', adjacent, playing]])
      })
    }
  }
}

test('Android dropping its error field before loading cannot trigger a retry loop', async (t) => {
  const { render, activations } = await player(t, true)
  Object.assign(native, {
    currentIndex: 11,
    isLoaded: false,
    playing: false,
    error: { code: 3003 },
  })
  render()
  native.error = undefined
  render()
  control(render, '重试播放')
  assert.deepEqual(activations, [])
  control(render, '上一首').onPress()
  assert.deepEqual(activations, [['pc:test', 44, true]])
})

test('an explicit pause during buffering overrides playback intent on a failed skip', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, activations } = await player(t, true)
  Object.assign(native, { currentIndex: 11, isLoaded: false, isBuffering: true })
  control(render, '暂停').onPress()
  render()
  t.mock.timers.tick(8000)
  control(render, '上一首').onPress()
  assert.deepEqual(activations, [['pc:test', 44, false]])
})

test('a play request while buffering preserves the original eight-second timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render, activations } = await player(t)
  Object.assign(native, { currentIndex: 0, isLoaded: false, isBuffering: true })
  render()
  t.mock.timers.tick(7000)
  control(render, '播放').onPress()
  render()
  t.mock.timers.tick(1000)
  control(render, '上一首').onPress()
  assert.deepEqual(activations, [['pc:test', 22, true]])
})

test('stale failure actions cannot restart a track after the native index changes', async (t) => {
  const { render, activations } = await player(t, true)
  Object.assign(native, { isLoaded: false, playing: false, error: { code: 3003 } })
  render()
  const retry = control(render, '重试播放')
  const skip = control(render, '下一首')
  native.currentIndex = 6
  retry.onPress()
  skip.onPress()
  assert.deepEqual(activations, [])
})

test('a late timeout cannot turn an already loaded song into a failure before its next event', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { render } = await player(t, true)
  Object.assign(native, { isLoaded: false, isBuffering: true })
  render()
  Object.assign(native, { isLoaded: true, isBuffering: false })
  t.mock.timers.tick(8000)
  assert.ok(!elements(render()).some((element) => element.props.accessibilityRole === 'alert'))
})

test('late playback and background events cannot save a retired queue over the new selection', async (t) => {
  const { render, activations, library } = await player(t, true)
  const background = appStateChanged
  Object.assign(native, {
    currentIndex: 11,
    isLoaded: false,
    playing: false,
    error: { code: 3003 },
  })
  render()
  control(render, '下一首').onPress()
  const next = library.queue('pc:test', 48)
  library.remember('pc:test', next.items[next.index], 3)
  Object.assign(native, { error: null, isLoaded: true, playing: true, currentTime: 23 })
  background('background')
  render()
  assert.deepEqual(activations, [['pc:test', 48, true]])
  assert.equal(library.restore().seconds, 3)
})

test('recovered audio ignores the previous retry button for the same track', async (t) => {
  const { render, activations } = await player(t, false)
  Object.assign(native, { isLoaded: false, error: { code: 3003 } })
  render()
  const retry = control(render, '重试播放')
  Object.assign(native, { isLoaded: true, error: null })
  render()
  control(render, '播放')
  retry.onPress()
  assert.deepEqual(activations, [])
})

test('retry at an errored boundary starts only on request and only once', async (t) => {
  const { render, activations } = await player(t, false)
  Object.assign(native, { currentIndex: 0, isLoaded: false, error: { code: 3003 } })
  render()
  const retry = control(render, '重试播放')
  retry.onPress()
  retry.onPress()
  assert.deepEqual(activations, [['pc:test', 24, true]])
})

for (const [pos, label] of [
  [0, '上一首'],
  [50, '下一首'],
]) {
  test(`${label} stays disabled at the actual playlist endpoint ${pos} after a failure`, async (t) => {
    const { render } = await player(t, false, '', pos)
    Object.assign(native, { isLoaded: false, error: { code: 3003 } })
    render()
    control(render, '重试播放')
    const button = elements(render()).find((el) => el.props.accessibilityLabel === label)
    assert.equal(button.props.disabled, true)
  })
}

test('an active lock screen follows paused skips without starting playback', async (t) => {
  const { render, lockScreen } = await player(t, true)
  control(render, '暂停').onPress()
  control(render, '下一首').onPress()
  render()
  assert.deepEqual(lockScreen.at(-1), { title: '录音4', artist: '示例' })
  assert.equal(native.playing, false)
})

test('a failed progress write can recover on the next status instead of skipping a whole interval', async (t) => {
  const { render, saved, library } = await player(t, true)
  const remember = library.remember
  library.remember = () => {
    throw Error('disk full')
  }
  native.currentTime = 10
  render()
  library.remember = remember
  native.currentTime = 10.5
  render()
  assert.deepEqual(saved.at(-1), ['pc:test', 30, 10.5])
  assert.ok(!elements(render()).some((element) => element.props.accessibilityRole === 'alert'))
})
