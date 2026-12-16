import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { readPreview } from '../components/toolkit/file-preview.mjs'

const max = 64 * 1024
const hex = (value) => Buffer.from(value, 'hex')
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)

async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'fitbay-text-preview-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }))
  return async (name, data) => {
    const file = path.join(dir, name)
    await writeFile(file, data)
    return file
  }
}

// Exercise the toolkit's custom scheme with no BrowserWindow, display or network.
async function verifyProtocol() {
  const { app, protocol, net, nativeImage } = createRequire(import.meta.url)('electron')
  try {
    const profile = process.env.FITBAY_PREVIEW_TEST
    assert.equal(process.env.WORKBENCH_TEST_BACKGROUND, '1')
    assert.ok(
      profile &&
        path.dirname(profile) === tmpdir() &&
        path.basename(profile).startsWith('fitbay-text-preview-'),
    )
    app.setPath('userData', profile)
    protocol.registerSchemesAsPrivileged([
      { scheme: 'fitbay-preview', privileges: { standard: true, secure: true, stream: true } },
    ])
    await app.whenReady()
    const file = path.join(app.getPath('userData'), '样例')
    await writeFile(file, hex('d6d0cec495328236'))
    assert.equal((await readPreview(file)).text, '中文𠀀')
    await writeFile(file, png)
    const asset = await readPreview(file)
    const url = `fitbay-preview://asset/fixture.${asset.ext}`
    protocol.handle('fitbay-preview', async (request) => {
      if (request.url !== url || request.method !== 'GET' || !(await asset.isCurrent()))
        return new Response(null, { status: 404 })
      return net.fetch(pathToFileURL(file).href)
    })
    const response = await net.fetch(url)
    assert.equal(response.status, 200)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert.deepEqual(bytes, png)
    assert.deepEqual(nativeImage.createFromBuffer(bytes).getSize(), { width: 1, height: 1 })
    await rename(file, `${file}.old`)
    await writeFile(file, png)
    assert.equal((await net.fetch(url)).status, 404)
    app.exit(0)
  } catch (err) {
    console.error(err)
    app.exit(1)
  }
}
if (process.versions.electron) {
  // Complete ESM initialization before Electron can emit app.ready.
  void verifyProtocol()
} else {
  const { test } = await import('node:test')
  test('优先严格 UTF-8，识别 GBK、GB18030 四字节、UTF-16 双端序和 README', async (t) => {
    const put = await fixture(t)
    for (const [name, data, expected] of [
      ['README', '<script>纯文本</script>', '<script>纯文本</script>'],
      ['README', '\uFEFF中文', '中文'],
      ['示例.TXT', hex('d6d0cec40d0a'), '中文\r\n'],
      ['说明.md', hex('d6d0cec495328236'), '中文𠀀'],
      ['繁体.txt', hex('fffe2d4e8765'), '中文'],
      ['README', hex('feff4e2d6587'), '中文'],
    ])
      assert.deepEqual(await readPreview(await put(name, data)), {
        name,
        kind: 'text',
        text: expected,
        truncated: false,
      })
  })
  test('最多 64 KiB，边界上的残缺字符不显示，也不破坏前文', async (t) => {
    const put = await fixture(t)
    for (const [prefix, last, expected] of [
      [Buffer.from('手册'), Buffer.from('🌍'), '手册'],
      [hex('d6d0cec4'), hex('cec4'), '中文'],
      [hex('d6d0cec4'), hex('95328236'), '中文'],
      [hex('fffe2d4e'), hex('3dd800de'), '中'],
    ]) {
      for (let i = 1; i < last.length; i++) {
        const padding = max - prefix.length - i
        if (prefix[0] === 0xff && padding % 2) continue
        const body = 'X'.repeat(prefix[0] === 0xff ? padding / 2 : padding)
        const content = Buffer.concat([
          prefix,
          Buffer.from(body, prefix[0] === 0xff ? 'utf16le' : 'utf8'),
          last,
        ])
        const result = await readPreview(await put('sample.txt', content))
        assert.equal(result.truncated, true)
        assert.equal(result.text.length, (expected + body).length)
        assert.ok(result.text === expected + body)
      }
    }
    const exact = await readPreview(await put('exact.txt', 'a'.repeat(max)))
    assert.equal(exact.text.length, max)
    assert.equal(exact.truncated, false)
  })
  test('拒绝二进制、可执行文件、损坏的编码与伪造的图片', async (t) => {
    const put = await fixture(t)
    const badCrc = Buffer.from(png)
    badCrc[29] ^= 1
    for (const [name, data] of [
      ['application.exe', 'plain text'],
      ['README', 'MZfake executable'],
      ['evil.txt', 'MZfake executable'],
      ['notes.txt', '\x7fELF'],
      ['blob.txt', '\x01\x02\x03xyz'],
      ['notes.txt', 'PK\x03\x04'],
      ['README', '%PDF-1.7\nbinary'],
      ['README', hex('fffe00004e2d0000')],
      ['README', hex('89504e470d0a1a0a')],
      ['README', badCrc],
      ['notes.txt', hex('d6d0ce')],
      ['notes.txt', hex('efbbbfd6d0')],
      ['notes.txt', hex('feff4e')],
      ['notes.txt', hex('8080808080808080')],
    ])
      await assert.rejects(readPreview(await put(name, data)), /文本|不支持/, name)
  })
  test('无扩展名 PNG 仅提供随机协议所需的类型和身份，不暴露路径。替换后失效', async (t) => {
    const put = await fixture(t)
    const file = await put('封面', png)
    const stamp = new Date('2025-01-02T12:00:00Z')
    await utimes(file, stamp, stamp)
    const asset = await readPreview(file)
    assert.deepEqual(JSON.parse(JSON.stringify(asset)), { name: '封面', kind: 'image', ext: 'png' })
    assert.ok(await asset.isCurrent())
    await rename(file, `${file}.old`)
    await writeFile(file, png)
    await utimes(file, stamp, stamp)
    assert.equal(await asset.isCurrent(), false)
    const link = path.join(path.dirname(file), 'link')
    await symlink(path.dirname(file), link, 'junction')
    await assert.rejects(readPreview(path.join(link, '封面')))
    for (const candidate of [
      '\\\\host\\share\\README',
      '//host/share/README',
      `${file}:text`,
      'README',
    ])
      await assert.rejects(readPreview(candidate))
  })
  test('本地协议读取无扩展名图片并拒绝替换，Electron 后台无窗口', async (t) => {
    const put = await fixture(t)
    const profile = path.dirname(await put('marker', ''))
    const electron = createRequire(import.meta.url)('electron')
    const env = { ...process.env, WORKBENCH_TEST_BACKGROUND: '1', FITBAY_PREVIEW_TEST: profile }
    delete env.ELECTRON_RUN_AS_NODE
    await promisify(execFile)(
      electron,
      [
        fileURLToPath(import.meta.url),
        '--disable-gpu',
        '--disable-background-networking',
        '--mute-audio',
        `--user-data-dir=${profile}`,
      ],
      { windowsHide: true, timeout: 12000, env },
    )
  })
}
