// npm run build:prototype -- --windows-candidate
// node scripts/build-windows-candidate.mjs --verify <unpacked directory>
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, lstat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export function candidateMode(args) {
  if (!args.includes('--windows-candidate')) return false
  if (args.length !== 1) throw Error('候选入口不能与其他打包参数混用')
  return true
}

export async function checkPrerequisites(platform, arch, root = process.cwd()) {
  if (platform !== 'win32' || arch !== 'x64') throw Error('本地候选包需要 Windows x64')
  const missing = []
  for (const file of [
    'node_modules/electron/dist/electron.exe',
    'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node',
    'node_modules/@zxing/library/package.json',
    'components/workflow/node_modules/esbuild/package.json',
    'components/workflow/node_modules/@xyflow/react/package.json',
    'out/renderer/index.html',
  ]) {
    if (!(await lstat(path.resolve(root, file)).catch(() => undefined))?.isFile())
      missing.push(file)
  }
  if (missing.length) throw Error('候选包前置文件缺失 ' + missing.join(', '))
}

// Change only private staged copies. Refuse to silently ship a partially adapted host.
function once(source, before, after) {
  const parts = source.split(before)
  if (parts.length !== 2) throw Error('请重新核对候选包入口 ' + before)
  return parts.join(after)
}
export function candidateDiscovery(source) {
  const local = once(source, 'const directory = installDirectory(name)', "const directory = ''")
  return once(
    local,
    'if (!Object.hasOwn(names, id)) return',
    "if (id === 'prompts' || !Object.hasOwn(names, id)) return",
  )
}
export function candidateMain(source, product) {
  let output = once(source, "'FitBay', 'desktop-profile'", "'FitBay Candidate', 'desktop-profile'")
  if (product === 'toolkit') return output
  if (product === 'workbench') {
    for (const entry of ["path.join(here, '../assets/index.html')", 'workflowFile'])
      output = once(
        output,
        'if (!app.isPackaged && existsSync(' + entry + '))',
        'if (existsSync(' + entry + '))',
      )
  }
  for (const [before, after] of [
    ['componentInstallation(installation,', 'componentInstallation(undefined,'],
    ['installable: Boolean(packaged)', 'installable: false'],
    [
      'request: (...args) => net.fetch(...args)',
      "request: async () => { throw Error('本地候选版不检查更新') }",
    ],
    ['if (!background) {', 'if (!app.isPackaged && !background) {'],
    [
      'else if (installation && !background)',
      'else if (!app.isPackaged && installation && !background)',
    ],
    [
      'pendingInstall ??= installMusic(shell, here)',
      "pendingInstall ??= Promise.resolve('cancelled')",
    ],
  ])
    output = once(output, before, after)
  return output
}

const products = [
  ['workbench', '', 'FitBay.exe'],
  ['music', 'Music', 'FitBay Music.exe'],
  ['toolkit', 'Toolkit', 'FitBay Toolkit.exe'],
]
const extraHost = [
  'assets-bridge.mjs',
  'assets-png.mjs',
  'assets-window.mjs',
  'assets-preload.cjs',
  'workflow-window.mjs',
]
const localTools = ['local-files.mjs', 'image-bounds.mjs', 'word-pdf.ps1']
const required = [
  ...localTools.map((name) => 'host/toolkit-local/' + name),
  ...extraHost.map((name) => 'host/' + name),
  'host/workbench-preload.cjs',
  'workbench/index.html',
  'workbench/fitbay.png',
  'THIRD_PARTY_NOTICES.txt',
  'assets/index.html',
  'assets/app.js',
  'assets/library.mjs',
  'assets/style.css',
  'assets/tokens.css',
  'assets/editorWindow.css',
  'workflow/index.html',
  'workflow/workflow.js',
  'workflow/workflow.css',
  'workflow/THIRD-PARTY-NOTICES.txt',
  'host/toolkit-local/qr-worker.mjs',
  'host/toolkit-local/QR_NOTICES.txt',
]
const music = [
  'music/component.json',
  'music/component.js',
  'music/component.css',
  'music/index.html',
  'music/default-cover.png',
  'music/default-artist.webp',
  'music/pinyin-pro-LICENSE.txt',
  'host/music-service.mjs',
  'host/music-lan-controller.mjs',
  'host/music-lan-server.mjs',
  'host/music-preload.cjs',
  'host/music/store.mjs',
  'host/plugin-catalog.json',
  'scripts/music-source-mcp.mjs',
  'THIRD_PARTY_NOTICES.txt',
  ...['ipaddr.js', 'quickjs-emscripten', 'music-metadata'].map(
    (name) => 'node_modules/' + name + '/package.json',
  ),
]
const toolkit = [
  ...localTools,
  'image-tools.js',
  'image-geometry.mjs',
  'index.html',
  'view.js',
  'catalog.json',
  'recorder.js',
  'tokens.css',
  'qr-service.mjs',
  'qr-worker.mjs',
  'QR_NOTICES.txt',
  'prompt-actions.mjs',
]
const json = async (file) => JSON.parse(await readFile(file, 'utf8'))
export async function checkFiles(root) {
  const missing = []
  for (const [id, folder, exe] of products) {
    const files = id === 'workbench' ? required : id === 'music' ? music : toolkit
    const appFiles = [
      'package.json',
      'LICENSE',
      'node_modules/koffi/package.json',
      'node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node',
      id === 'toolkit' ? 'main.mjs' : 'host/main.mjs',
      ...files,
    ]
    for (const file of [
      exe,
      'LICENSE',
      'LICENSES.chromium.html',
      'icudtl.dat',
      'resources.pak',
      ...appFiles.map((f) => 'resources/app/' + f),
    ]) {
      const item = await lstat(path.join(root, folder, file)).catch(() => undefined)
      if (!item?.isFile() || !item.size) missing.push(path.posix.join(folder, file))
    }
  }
  if (missing.length) throw Error('候选包缺件 ' + missing.join(', '))
  const workbench = path.join(root, 'resources/app/workbench')
  const html = await readFile(path.join(workbench, 'index.html'), 'utf8')
  const refs = Array.from(html.matchAll(/(?:src|href)=["']([^"']+)["']/g), (match) => match[1])
  if (!refs.some((ref) => ref.endsWith('.js')) || !refs.some((ref) => ref.endsWith('.css')))
    throw Error('工作台缺少脚本或样式引用')
  for (const ref of refs) {
    if (!/^\.\/(?:assets\/)?[\w.-]+$/.test(ref)) throw Error('工作台资源路径无效 ' + ref)
    const file = await lstat(path.join(workbench, ref)).catch(() => undefined)
    if (!file?.isFile() || !file.size) throw Error('工作台资源缺失 ' + ref)
  }
  const manifest = await json(path.join(root, 'candidate.json'))
  for (const [id, folder] of products) {
    const dir = path.join(root, folder, 'resources/app')
    const pkg = await json(path.join(dir, 'package.json'))
    if (
      pkg.fitbayProduct !== id ||
      pkg.version !== manifest.version ||
      pkg.main !== (id === 'toolkit' ? 'main.mjs' : 'host/main.mjs')
    )
      throw Error('产品或版本不一致 ' + id)
    if ((await readdir(dir)).some((name) => name.toLowerCase() === 'prompts'))
      throw Error('候选包包含提示词库')
  }
  if ((await readdir(root)).some((name) => /^(fitbay )?prompts$/i.test(name)))
    throw Error('候选包包含提示词库')
}

export async function checksums(root) {
  const lines = []
  async function walk(relative) {
    for (const name of (await readdir(path.join(root, relative))).sort()) {
      const file = path.posix.join(relative, name)
      if (file === 'SHA256SUMS.txt') continue
      const full = path.join(root, file)
      const info = await lstat(full)
      if (info.isDirectory()) await walk(file)
      else if (info.isFile()) {
        const hash = createHash('sha256')
        for await (const part of createReadStream(full)) hash.update(part)
        lines.push(hash.digest('hex') + '  ' + file)
      } else throw Error('候选包禁止链接 ' + file)
    }
  }
  await walk('')
  return lines.join('\n') + '\n'
}
export async function verifyChecksums(root) {
  if ((await readFile(path.join(root, 'SHA256SUMS.txt'), 'utf8')) !== (await checksums(root)))
    throw Error('SHA256 文件清单不匹配')
}

export async function buildCandidate(prototype, prepareProduct) {
  const pkg = await json('package.json')
  const runtime = path.resolve('node_modules/electron/dist')
  const electron = (await readFile(path.join(runtime, 'version'), 'utf8')).trim()
  if (electron !== pkg.devDependencies.electron) throw Error('Electron 运行时版本与项目不符')
  const { revision } = await json(path.join(prototype, 'host/package.json'))
  if (!/^[a-f0-9]{7,64}$/.test(revision ?? '')) throw Error('无法确定候选版 Git 提交')
  await mkdir('dist', { recursive: true })
  const root = await mkdtemp(path.resolve('dist/windows-candidate-' + revision + '-'))
  await assembleCandidate({
    root,
    runtime,
    prototype,
    prepareProduct,
    version: pkg.version,
    electron,
    revision,
  })
  console.log('本地 Windows 候选目录', root)
}

export async function assembleCandidate({
  root,
  runtime,
  prototype,
  prepareProduct,
  version,
  electron,
  revision,
}) {
  for (const [id, folder, exe] of products) {
    const dest = path.join(root, folder)
    const dir = path.join(dest, 'resources/app')
    const { app, modules } = await prepareProduct(id, prototype)
    await cp(runtime, dest, {
      recursive: true,
      filter: (file) => !['electron.exe', 'default_app.asar'].includes(path.basename(file)),
    })
    await cp(path.join(runtime, 'electron.exe'), path.join(dest, exe))
    await cp(app, dir, { recursive: true })
    await cp(modules, path.join(dir, 'node_modules'), { recursive: true })
    const host = id === 'toolkit' ? dir : path.join(dir, 'host')
    const main = path.join(host, 'main.mjs')
    const discovery = path.join(host, 'installed-products.mjs')
    await writeFile(main, candidateMain(await readFile(main, 'utf8'), id))
    await writeFile(discovery, candidateDiscovery(await readFile(discovery, 'utf8')))
    if (id === 'workbench') {
      for (const name of extraHost)
        await cp(path.join(prototype, 'host', name), path.join(host, name))
      for (const name of ['assets', 'workflow'])
        await cp(path.join(prototype, name), path.join(dir, name), { recursive: true })
    }
  }
  await writeFile(
    path.join(root, 'candidate.json'),
    JSON.stringify(
      {
        version,
        revision,
        electron,
        platform: 'win32-x64',
        components: ['assets', 'workflow', 'music', 'toolkit'],
      },
      null,
      2,
    ) + '\n',
  )
  await checkFiles(root)
  await writeFile(path.join(root, 'SHA256SUMS.txt'), await checksums(root))
  await verifyChecksums(root)
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv[2] !== '--verify' || process.argv.length !== 4)
    throw Error('请使用 --verify <候选目录>')
  const root = path.resolve(process.argv[3])
  await checkFiles(root)
  await verifyChecksums(root)
  console.log('PASS 候选目录和 SHA256', root)
}
