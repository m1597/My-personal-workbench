export type Versions = {
  items: {
    canPlay?: boolean
    blocked?: string
    isCover?: boolean
    workId?: string
    key: string
    onlineId: string
    localId?: string
    title: string
    artist: string
    artistCredits?: { name: string; id?: string }[]
    album: string
    hasCover?: boolean
    duration?: number
    quality?: string[]
  }[]
  quality: string[]
  partial?: boolean
}
const versionMarker =
  /^(?:live\b|studio\b|acoustic\b|remix\b|instrumental\b|remaster(?:ed)?\b|original\b|radio edit\b|现场|現場|录音室|原版|伴奏|不插电|重制|翻唱|cover\b)/iu
const coverMarker = /^(?:翻唱|cover\b)/iu
export function versionSuffix(title: string) {
  // “A-B - Cover 原唱 (Live)” 中，首个连字符属于歌名，末尾现场标签不能遮住翻唱标记。
  const bracket = title.match(/[（(【\[]([^）)】\]]+)[）)】\]]\s*$/u)
  const tail = bracket?.[1].trim() ?? ''
  for (const separator of title.matchAll(/[-–—]/gu)) {
    const label = title.slice(separator.index + 1).trim()
    if (versionMarker.test(label))
      return {
        index: separator.index,
        label,
        cover: coverMarker.test(label) || coverMarker.test(tail),
      }
  }
  if (bracket) return { index: bracket.index, label: tail, cover: coverMarker.test(tail) }
}
function groupedVersions(items: Versions['items']) {
  const groups = new Map<string, { title: string; items: Versions['items'] }>()
  const normalize = (value: string) =>
    value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ')
  for (const item of items) {
    const suffix = versionSuffix(item.title)
    const base =
      suffix && versionMarker.test(suffix.label)
        ? item.title.slice(0, suffix.index).trim() || item.title
        : item.title
    const artist = normalize(item.artist)
    const known =
      artist && !/^(?:未知(?:艺人|艺术家|歌手)?|unknown(?: artist)?|n\/a|[-—–]+)$/iu.test(artist)
    const key = item.workId || (known ? JSON.stringify([normalize(base), artist]) : item.key)
    const group = groups.get(key) ?? { title: base, items: [] }
    group.items.push(item)
    groups.set(key, group)
  }
  return [...groups.values()].flatMap((group) => {
    const evidence =
      group.items[0].workId ||
      ['title', 'album'].some(
        (field) =>
          new Set(
            group.items
              .map((row) => row[field as 'title' | 'album' | 'duration'])
              .filter(Boolean)
              .map((v) => normalize(String(v)))
              .filter((v) => v !== '未知专辑'),
          ).size > 1,
      )
    return evidence ? [group] : group.items.map((item) => ({ title: item.title, items: [item] }))
  })
}
type Recording = Versions['items'][number]
export function skipReason(item: Recording, quality?: string) {
  if (item.localId) return '已入库'
  if (item.blocked) return item.blocked
  if (!item.quality?.length || (quality && !item.quality.includes(quality))) return '此音质不可下载'
  return ''
}
export function isCover(item: Recording) {
  const suffix = versionSuffix(item.title)
  return item.isCover || suffix?.cover
}

export function recordingGroups(items: Recording[], show: boolean, quality?: string) {
  return groupedVersions(items.filter((item) => !quality || show || !isCover(item)))
}
export function recordingSelection(
  groups: ReturnType<typeof recordingGroups>,
  picked: Set<string>,
  open: Set<string>,
  quality?: string,
) {
  const selected: Recording[] = []
  const defaults: Recording[] = []
  for (const group of groups) {
    const expanded = open.has(group.items[0].key)
    const start = selected.length
    let first: Recording | undefined
    for (const item of group.items) {
      if (skipReason(item, quality)) continue
      if (picked.has(item.key)) selected.push(item)
      if (expanded) defaults.push(item)
      first ??= item
    }
    // 收起后保留用户指定的版本。全选仅为尚未选择的组补上主版本。
    if (!expanded && first) defaults.push(selected[start] ?? first)
  }
  const all = defaults.length > 0 && defaults.every((item) => picked.has(item.key))

  return { selected, defaults, all }
}
