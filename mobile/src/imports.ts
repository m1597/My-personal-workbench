import { getDocumentAsync, type DocumentPickerAsset } from 'expo-document-picker'
import { Directory, File, Paths } from 'expo-file-system'
import { audioKey, audioSuffix, MAX_MANIFEST_BYTES, readManifest } from './manifest'
import type { Library, Track } from './library'
import type { LanClient, LanFile, LanManifest } from './lan'

const audio = new Directory(Paths.document, 'audio')
type AudioCopy = Pick<DocumentPickerAsset, 'uri' | 'size' | 'name'>

function cached(asset: Pick<AudioCopy, 'uri'>) {
  const file = new File(asset.uri)
  const cache = Paths.cache.uri.replace(/\/?$/, '/')
  if (!file.uri.startsWith(cache)) throw Error('无法取得临时副本')
  const relative = decodeURIComponent(file.uri.slice(cache.length))
  if (!relative || relative.split(/[\\/]/).includes('..')) throw Error('临时副本路径无效')
  return file
}

function cleanup(asset: Pick<AudioCopy, 'uri'>) {
  try {
    const file = cached(asset)
    if (file.exists) file.delete()
  } catch {
    // Only picker copies in the app cache can be removed. Never delete a user file.
  }
}

export async function pickList() {
  const result = await getDocumentAsync({ type: '*/*', copyToCacheDirectory: true })
  const asset = result.assets?.[0]
  if (!asset) return null
  try {
    const file = cached(asset)
    if (
      !asset.name.toLowerCase().endsWith('.json') ||
      file.size < 1 ||
      file.size > MAX_MANIFEST_BYTES
    )
      throw Error('请选择小于 8 MiB 的 FitBay JSON 歌单')
    return readManifest(await file.text())
  } finally {
    cleanup(asset)
  }
}

export function audioUri(row: Track) {
  if (!row.key || !row.ext) throw Error('未离线')
  return new File(audio, row.key + '.' + row.ext).uri
}

async function importFile(lib: Library, asset: AudioCopy, shared?: LanFile, signal?: AbortSignal) {
  checkActive(signal)
  const ext = audioSuffix(asset.name)
  const temp = cached(asset)
  const size = temp.size
  if (asset.size != null && asset.size !== size) throw Error('文件不完整')
  // SDK 58 digests on the native side with a bounded stream, never JS bytes or base64.
  const digest = await temp.digest('MD5')
  checkActive(signal)
  const key = audioKey(digest, size)
  if (shared && (key !== shared.key || digest !== shared.md5)) throw Error('音频校验失败')
  const found = lib.file(key)
  const name = `${key}.${found?.ext ?? ext}`
  const target = new File(audio, name)
  const backupName = `${name}.bak`
  const backup = new File(audio, backupName)
  // A previous rename may have been interrupted before the new file became visible.
  if (backup.exists && !target.exists) new File(audio, backupName).rename(name)
  const replacing = target.exists
  const index = () => {
    if (!found)
      lib.saveFile({ key, ext, size, title: asset.name.slice(0, -ext.length - 1) || asset.name })
  }
  if (replacing && target.size === size && (await target.digest('MD5')) === digest) {
    if (shared && (await target.digest('SHA-256')) !== shared.sha256)
      throw Error('本地已有同编号的不同音频，已保留原文件')
    checkActive(signal)
    if (found) return false
    index()
    return true
  }
  checkActive(signal)
  if (backup.exists) throw Error('已有未恢复的备份')

  // Expo changes the source File's URI on move and rename. Keep fixed path handles for cleanup.
  const stageName = `${name}.${Date.now()}.part`
  const stage = new File(audio, stageName)
  if (stage.exists) throw Error('临时文件已存在')
  try {
    await temp.move(stage)
    checkActive(signal)
    if (
      !stage.exists ||
      stage.size !== size ||
      (shared
        ? (await stage.digest('SHA-256')) !== shared.sha256
        : (await stage.digest('MD5')) !== digest)
    )
      throw Error('未能保存完整音频')
    checkActive(signal)

    // No awaits between moving the old file aside and committing the synchronous SQLite write.
    if (replacing) new File(audio, name).rename(backupName)
    let installed = false
    try {
      new File(audio, stageName).rename(name)
      installed = true
      if (!target.exists || target.size !== size) throw Error('未能保存完整音频')
      index()
    } catch (error) {
      if (installed && target.exists) target.delete()
      if (replacing && !target.exists) backup.rename(name)
      throw error
    }
  } catch (error) {
    if (stage.exists) stage.delete()
    throw error
  }
  if (replacing) {
    try {
      backup.delete()
    } catch {
      // The new file and index are committed. Keep the backup if cleanup fails.
    }
  }
  return true
}

let pickingAudio = false

function checkActive(signal?: AbortSignal) {
  if (signal?.aborted) throw Error('已取消')
}

export async function planSync(lib: Library, data: LanManifest, signal: AbortSignal) {
  const files: LanFile[] = []
  let bytes = 0
  for (const item of data.files) {
    checkActive(signal)
    const row = lib.file(item.key)
    if (row) {
      const local = new File(audio, item.key + '.' + row.ext)
      if (
        local.exists &&
        local.size === item.size &&
        (await local.digest('SHA-256')) === item.sha256
      )
        continue
    }
    files.push(item)
    bytes += item.size
  }
  checkActive(signal)
  return { files, bytes }
}

async function download(lib: Library, client: LanClient, item: LanFile, signal: AbortSignal) {
  const temp = new File(Paths.cache, 'fitbay-sync-' + Date.now() + '.part')
  const asset = { uri: temp.uri, name: item.fileName, size: item.size }
  temp.create()
  try {
    const handle = temp.open()
    try {
      let offset = 0
      while (offset < item.size) {
        checkActive(signal)
        const chunk = await client.readChunk(item.id, offset, signal)
        checkActive(signal)
        if (!chunk.length || chunk.length > item.size - offset) throw Error('音频分块无效')
        await handle.writeBytes(chunk)
        offset += chunk.length
      }
    } finally {
      handle.close()
    }
    checkActive(signal)
    await importFile(lib, asset, item, signal)
  } finally {
    cleanup(asset)
  }
}

export async function syncMusic(
  lib: Library,
  client: LanClient,
  data: LanManifest,
  offline: boolean,
  signal: AbortSignal,
  report: (message: string) => void,
) {
  if (pickingAudio) throw Error('正在导入歌曲，请稍后再试')
  pickingAudio = true
  try {
    checkActive(signal)
    if (offline) {
      audio.create({ intermediates: true, idempotent: true })
      report('正在核对本地音频')
      const { files, bytes } = await planSync(lib, data, signal)
      if (bytes && Paths.availableDiskSpace < bytes + 16 * 1024 * 1024)
        throw Error('手机空间不足，可选择只同步歌单')
      for (const [index, file] of files.entries()) {
        checkActive(signal)
        report('正在离线保存 ' + (index + 1) + ' / ' + files.length)
        await download(lib, client, file, signal)
      }
    }
    checkActive(signal)
    lib.importList(data.playlist)
  } finally {
    pickingAudio = false
  }
}

export async function pickAudio(lib: Library, report: (s: string) => void, signal?: AbortSignal) {
  if (pickingAudio || signal?.aborted) return null
  pickingAudio = true
  try {
    return await importSelection(lib, report, signal)
  } finally {
    pickingAudio = false
  }
}

async function importSelection(lib: Library, report: (s: string) => void, signal?: AbortSignal) {
  audio.create({ intermediates: true, idempotent: true })
  const result = await getDocumentAsync({
    type: 'audio/*',
    multiple: true,
    copyToCacheDirectory: true,
  })
  if (result.canceled) return null
  let added = 0,
    skipped = 0,
    failed = 0
  for (const [i, asset] of result.assets.entries()) {
    try {
      // The picker creates all cache copies up front. Keep cleaning them after cancellation.
      if (signal?.aborted) continue
      report(`校验音频 ${i + 1} / ${result.assets.length}`)
      if (await importFile(lib, asset, undefined, signal)) added++
      else skipped++
    } catch {
      if (!signal?.aborted) failed++
    } finally {
      cleanup(asset)
    }
  }
  const remaining = result.assets.length - added - skipped - failed
  return (
    (remaining ? `已取消，剩余 ${remaining} 首未处理。` : '') +
    `导入 ${added} 首，重复 ${skipped} 首` +
    (failed ? `，失败 ${failed} 首。请检查格式和可用空间后重试。` : '')
  )
}
