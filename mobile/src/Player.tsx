import { useEffect, useMemo, useRef, useState } from 'react'
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native'
import { useAudioPlaylist, useAudioPlaylistStatus, setAudioModeAsync } from 'expo-audio'
import Slider from '@react-native-community/slider'
import Pause from 'lucide-react-native/icons/pause'
import Play from 'lucide-react-native/icons/play'
import SkipBack from 'lucide-react-native/icons/skip-back'
import SkipForward from 'lucide-react-native/icons/skip-forward'
import { color, font, radius } from './theme'
import type { Library, Queue, Track } from './library'
import { audioUri } from './imports'

export type Session = { queue: Queue; seconds: number; start: boolean; generation: number }
type Props = {
  session: Session
  library: Library
  activate: (list: string, pos: number, start: boolean) => void
  select: (row: Track) => void
}

function clock(seconds: number) {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  return Math.floor(value / 60) + ':' + String(value % 60).padStart(2, '0')
}

export function Player({ session, library, activate, select }: Props) {
  const { queue, seconds, start } = session
  const sources = useMemo(() => queue.items.map(audioUri), [queue])
  const player = useAudioPlaylist({ sources, updateInterval: 500 })
  const status = useAudioPlaylistStatus(player)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState('')
  const [failedAt, setFailedAt] = useState<number | null>(null)
  const currentFailure = useRef<number | null>(null)
  const [drag, setDrag] = useState<number | null>(null)
  const dragFrom = useRef<number | null>(null)
  const wasPlaying = useRef(start)
  const lockTrack = useRef<Track | null>(null)
  const lastSave = useRef('')
  const current = ready ? status.currentIndex : queue.index
  const failed = failedAt === current
  const canGoBack = (ready || failed) && (current > 0 || (failed && queue.before))
  const canGoForward =
    (ready || failed) && (current < queue.items.length - 1 || (failed && queue.after))
  // Android sends an extra error object in its playlist event. Keep native paths out of the UI.
  const decodeError = 'error' in status && Boolean(status.error)
  const loaded = ready && status.isLoaded && !decodeError
  // A change in play intent while waiting for audio must not restart the load timeout.
  const settledPlaying = loaded || status.didJustFinish ? status.playing : null
  const atWindowEdge =
    (current === 0 && queue.before) || (current === queue.items.length - 1 && queue.after)
  const recenter = atWindowEdge && loaded && !status.isBuffering && !failed
  const message = failed ? '播放失败，可点播放重试或切换歌曲' : error
  const track = queue.items[current] ?? queue.items[queue.index]
  if (!track) throw Error('队列没有可用歌曲')
  const retired = useRef(false)
  const duration = Number.isFinite(status.duration) ? status.duration : 0

  useEffect(() => {
    let alive = true
    retired.current = false
    async function initialize() {
      await setAudioModeAsync({
        playsInSilentMode: true,
        shouldPlayInBackground: true,
        interruptionMode: 'doNotMix',
      })
      if (!alive) return
      if (queue.index) player.skipTo(queue.index)
      if (seconds > 0) await player.seekTo(seconds)
      if (!alive) return
      setReady(true)
      if (start) player.play()
    }
    initialize().catch(() => {
      if (alive) setFailedAt(queue.index)
    })
    return () => {
      alive = false
      retired.current = true
    }
  }, [player, queue, seconds, start])

  useEffect(() => {
    if (!ready || retired.current || player.currentIndex !== current) return
    select(track)
    setDrag(null)
    setError('')
  }, [ready, player, current, track, select])

  useEffect(() => {
    currentFailure.current = failedAt
  }, [failedAt])

  useEffect(() => {
    if (!recenter || retired.current || player.currentIndex !== current) return
    retired.current = true
    activate(queue.list, track.pos, status.playing)
  }, [recenter, player, current, queue.list, track.pos, status.playing, activate])

  useEffect(() => {
    if (!ready || retired.current || player.currentIndex !== current) return
    if (!status.playing && (!lockTrack.current || lockTrack.current === track)) return
    const metadata = { title: track.title, artist: track.artist }
    try {
      if (status.playing) {
        player.setActiveForLockScreen(true, metadata, {
          showPreviousTrack: true,
          showNextTrack: true,
        })
      } else player.updateLockScreenMetadata(metadata)
      lockTrack.current = track
    } catch {
      setError('设备未启用锁屏控制')
    }
  }, [player, ready, current, track, status.playing])

  useEffect(() => {
    if (!ready || retired.current || current !== player.currentIndex) return
    if (decodeError) {
      setFailedAt(current)
      return
    }
    if (settledPlaying !== null) {
      setFailedAt(null)
      wasPlaying.current = settledPlaying
      return
    }
    const id = setTimeout(() => {
      if (!retired.current && current === player.currentIndex && !player.isLoaded)
        setFailedAt(current)
    }, 8000)
    return () => clearTimeout(id)
  }, [ready, player, current, decodeError, settledPlaying])

  useEffect(() => {
    if (!loaded || retired.current || current !== player.currentIndex) return
    const position = status.playing ? Math.floor(status.currentTime / 10) : status.currentTime
    const marker = `${current}/${position}/${status.playing}`
    if (marker === lastSave.current) return
    try {
      library.remember(queue.list, track, status.currentTime)
      lastSave.current = marker
      setError((old) => (old === '播放进度未保存' ? '' : old))
    } catch {
      setError('播放进度未保存')
    }
  }, [status, current, player, queue, library, track, loaded])

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' && ready && !retired.current && player.isLoaded) {
        const row = queue.items[player.currentIndex]
        try {
          if (row) library.remember(queue.list, row, player.currentTime)
        } catch {
          setError('播放进度未保存')
        }
      }
    })
    return () => subscription.remove()
  }, [player, queue, library, ready])

  function staleControl() {
    return (
      retired.current ||
      failedAt !== currentFailure.current ||
      (ready && player.currentIndex !== current)
    )
  }

  const skip = (direction: -1 | 1) => {
    if (staleControl()) return
    if (failed) {
      // Look past either native window edge without activating the failed track again.
      const around = library.queue(queue.list, track.pos)
      if (!around || around.items[around.index]?.key !== track.key) return
      const next = around.items[around.index + direction]
      if (!next) return
      retired.current = true
      activate(queue.list, next.pos, wasPlaying.current)
    } else if (direction < 0) player.previous()
    else player.next()
  }

  const toggle = () => {
    if (staleControl()) return
    if (!failed && status.playing) {
      wasPlaying.current = false
      player.pause()
    } else if (
      failed ||
      status.didJustFinish ||
      (duration > 0 && status.currentTime >= duration - 0.1)
    ) {
      retired.current = true
      activate(queue.list, track.pos, true)
    } else {
      wasPlaying.current = true
      player.play()
    }
  }

  return (
    <View style={styles.player}>
      <View style={styles.row}>
        <View style={styles.label}>
          <Text numberOfLines={1} style={styles.title}>
            {track.title}
          </Text>
          <Text numberOfLines={1} style={styles.muted}>
            {track.artist}
          </Text>
        </View>
        <Pressable
          accessibilityLabel="上一首"
          accessibilityRole="button"
          style={styles.button}
          disabled={!canGoBack}
          onPress={() => skip(-1)}
        >
          <SkipBack color={canGoBack ? color.text : color['text-muted']} size={20} />
        </Pressable>
        <Pressable
          accessibilityLabel={failed ? '重试播放' : status.playing ? '暂停' : '播放'}
          accessibilityRole="button"
          disabled={!ready && !failed}
          style={[styles.button, styles.primary]}
          onPress={toggle}
        >
          {status.playing && !failed ? (
            <Pause size={20} color={color['on-accent']} fill={color['on-accent']} />
          ) : (
            <Play size={20} color={color['on-accent']} fill={color['on-accent']} />
          )}
        </Pressable>
        <Pressable
          accessibilityLabel="下一首"
          accessibilityRole="button"
          style={styles.button}
          disabled={!canGoForward}
          onPress={() => skip(1)}
        >
          <SkipForward color={canGoForward ? color.text : color['text-muted']} size={20} />
        </Pressable>
      </View>
      <View style={styles.row}>
        <Text style={styles.muted}>{clock(drag ?? status.currentTime)}</Text>
        <Slider
          style={styles.slider}
          accessibilityLabel="播放进度"
          disabled={!ready || failed || !duration}
          value={drag ?? (Number.isFinite(status.currentTime) ? status.currentTime : 0)}
          maximumValue={duration || 1}
          minimumTrackTintColor={color.accent}
          thumbTintColor={color.accent}
          maximumTrackTintColor={color.stroke}
          onSlidingStart={() => {
            dragFrom.current = current
          }}
          onValueChange={(value) => {
            if (dragFrom.current === null || dragFrom.current === current) setDrag(value)
          }}
          onSlidingComplete={(value) => {
            const origin = dragFrom.current ?? current
            dragFrom.current = null
            setDrag(null)
            if (origin !== current || staleControl()) return
            player.seekTo(value).catch(() => setError('无法跳转'))
          }}
        />
        <Text style={styles.muted}>{clock(duration)}</Text>
      </View>
      {message ? (
        <Text accessibilityRole="alert" style={styles.muted} numberOfLines={2}>
          {message}
        </Text>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  player: {
    backgroundColor: color['solid-surface'],
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderTopWidth: 1,
    borderTopColor: color.stroke,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  label: { flex: 1, gap: 3 },
  title: { fontSize: font.heading, fontWeight: '500', color: color.text },
  muted: { fontSize: font.caption, color: color['text-secondary'], fontVariant: ['tabular-nums'] },
  slider: { flex: 1, height: 36 },
  button: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  primary: { backgroundColor: color.accent, borderRadius: radius.panel },
})
