import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const candidate = () => import('./build-windows-candidate.mjs')
const source = (file) => readFile(file, 'utf8')

test('候选入口独立启用，稳定版仍跳过开发组件并包含原有安装项', async () => {
  const pkg = JSON.parse(await source('package.json'))
  assert.match(pkg.scripts['dist:win'], /--skip-dev-components .*build-installers/)
  assert.match(await source('scripts/build-installers.mjs'), /prompts: \['Prompts'/)
  const { candidateMode } = await candidate()
  assert.equal(candidateMode([]), false)
  assert.equal(candidateMode(['--skip-dev-components']), false)
  assert.equal(candidateMode(['--windows-candidate']), true)
  assert.throws(() => candidateMode(['--windows-candidate', '--skip-dev-components']))
  const entry = await source('scripts/build-component-prototype.mjs')
  assert.match(entry, /candidateMode\(process.argv.slice\(2\)\)/)
  assert.match(entry, /await buildCandidate\(root, prepareProduct\)/)
  assert.match(entry, /if \(candidate && output !== 'music'\) continue/)
  assert.match(
    await source('scripts/prepare-package.mjs'),
    /prepareProduct\(product, candidateRoot\)/,
  )
})

test('候选构建预检拒绝错误目标平台和不完整依赖', async () => {
  const { checkPrerequisites } = await candidate()
  await assert.rejects(checkPrerequisites('linux', 'x64'), /Windows x64/)
  await assert.rejects(checkPrerequisites('win32', 'arm64'), /Windows x64/)
  await mkdir('tmp', { recursive: true })
  const root = await mkdtemp(path.resolve('tmp/candidate-deps-'))
  await assert.rejects(checkPrerequisites('win32', 'x64', root), /esbuild/)
})

test('只改候选副本，宿主开启 Assets、Workflow 并隔离安装、更新和用户目录', async () => {
  const { candidateMain } = await candidate()
  const main = await source('examples/component-host/main.mjs')
  const output = candidateMain(main, 'workbench')
  assert.match(output, /if \(existsSync\(workflowFile\)\)/)
  assert.ok(output.includes("if (existsSync(path.join(here, '../assets/index.html')))"))
  assert.match(output, /componentInstallation\(undefined,/)
  assert.match(output, /installable: false/)
  assert.doesNotMatch(output, /'FitBay', 'desktop-profile'|request: .*net.fetch/)
  assert.match(candidateMain(main, 'music'), /!app.isPackaged && existsSync\(workflowFile\)/)
  assert.match(
    candidateMain(await source('components/toolkit/main.mjs'), 'toolkit'),
    /FitBay Candidate/,
  )
  assert.throws(() => candidateMain(main.replaceAll('workflowFile', 'changed'), 'workbench'))
})

test('仅从候选目录定位组件，不复用当前安装项，清单检测篡改和多余文件', async () => {
  const { candidateDiscovery, checksums, verifyChecksums } = await candidate()
  await mkdir('tmp', { recursive: true })
  const root = await mkdtemp(path.resolve('tmp/candidate-test-'))
  const put = async (file, content = 'fixture') => {
    const target = path.join(root, file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, content)
  }
  const app = path.join(root, 'resources/app')
  await put('resources/app/package.json', JSON.stringify({ fitbayProduct: 'workbench' }))
  const module = path.join(root, 'discovery.mjs')
  await writeFile(
    module,
    candidateDiscovery(await source('examples/component-host/installed-products.mjs')),
  )
  const { installedProducts } = await import(pathToFileURL(module))
  const installation = await installedProducts(app)
  for (const product of ['Music', 'Toolkit', 'Prompts']) {
    const id = product.toLowerCase()
    const base = product + '/resources/app/'
    await put(product + '/FitBay ' + product + '.exe')
    await put(base + 'package.json', JSON.stringify({ fitbayProduct: id, version: '1' }))
    await put(base + 'main.mjs')
    await put(base + id + '/index.html')
    await put(base + id + '/component.json')
    await put(base + 'host/music-service.mjs')
    assert.equal(
      await installation.find(id),
      id === 'prompts' ? undefined : path.resolve(root, base),
    )
  }
  assert.equal(await installation.registered('workbench'), undefined)
  const hashes = await checksums(root)
  await put('SHA256SUMS.txt', hashes)
  await verifyChecksums(root)
  await put('Toolkit/resources/app/main.mjs', 'changed')
  await assert.rejects(verifyChecksums(root), /SHA256/)
  await put('Toolkit/resources/app/main.mjs')
  await put('extra.txt')
  await assert.rejects(verifyChecksums(root), /SHA256/)
})

test('工作流许可、素材库桥和原生依赖缺失时拒绝出包', async () => {
  const { checkFiles } = await candidate()
  await mkdir('tmp', { recursive: true })
  const root = await mkdtemp(path.resolve('tmp/candidate-missing-'))
  await assert.rejects(checkFiles(root), /workflow\/THIRD-PARTY-NOTICES.txt/)
  await assert.rejects(checkFiles(root), /assets-bridge.mjs/)
  await assert.rejects(checkFiles(root), /koffi.node/)
})

test('轻量本地组装覆盖三个可执行目录以及实际页面资源引用', async () => {
  const { assembleCandidate, verifyChecksums, checkFiles } = await candidate()
  await mkdir('tmp', { recursive: true })
  const base = await mkdtemp(path.resolve('tmp/local-candidate-'))
  const runtime = path.join(base, 'runtime')
  const prototype = path.join(base, 'prototype')
  const root = path.join(base, 'result')
  const put = async (folder, file, data = 'fixture') => {
    const target = path.join(folder, file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, data)
  }
  const files = async (folder, names) => {
    for (const file of names.split(/\s+/)) await put(folder, file)
  }
  await files(
    runtime,
    'electron.exe LICENSE LICENSES.chromium.html icudtl.dat resources.pak resources/default_app.asar',
  )
  await files(
    prototype,
    'host/assets-bridge.mjs host/assets-preload.cjs host/assets-window.mjs host/workflow-window.mjs assets/index.html assets/library.mjs assets/style.css assets/app.js assets/tokens.css workflow/index.html workflow/workflow.js workflow/workflow.css workflow/THIRD-PARTY-NOTICES.txt',
  )
  await put(prototype, 'host/assets-png.mjs')
  await put(prototype, 'assets/editorWindow.css')
  const prepare = async (id, from) => {
    assert.equal(from, prototype)
    const app = path.join(base, id, 'app')
    const modules = path.join(base, id, 'modules')
    const main = id === 'toolkit' ? 'main.mjs' : 'host/main.mjs'
    await put(app, 'package.json', JSON.stringify({ fitbayProduct: id, main, version: '1.0.0' }))
    await put(
      app,
      main,
      await source(
        id === 'toolkit' ? 'components/toolkit/main.mjs' : 'examples/component-host/main.mjs',
      ),
    )
    await put(
      app,
      path.join(path.dirname(main), 'installed-products.mjs'),
      await source('examples/component-host/installed-products.mjs'),
    )
    await files(app, 'LICENSE THIRD_PARTY_NOTICES.txt')
    await files(modules, 'koffi/package.json @koromix/koffi-win32-x64/win32_x64/koffi.node')
    if (id === 'workbench') {
      await files(
        app,
        'host/workbench-preload.cjs workbench/fitbay.png host/toolkit-local/qr-worker.mjs host/toolkit-local/QR_NOTICES.txt host/toolkit-local/image-bounds.mjs host/toolkit-local/local-files.mjs host/toolkit-local/word-pdf.ps1 workbench/assets/a.js workbench/assets/b.css',
      )
      await put(
        app,
        'workbench/index.html',
        '<script src="./assets/a.js"></script><link href="./assets/b.css">',
      )
    } else if (id === 'music') {
      await files(app, 'host/music-lan-controller.mjs host/music-lan-server.mjs')
      await files(
        app,
        'music/component.json music/index.html music/component.css music/component.js music/default-cover.png music/default-artist.webp music/pinyin-pro-LICENSE.txt host/music-service.mjs host/music-preload.cjs host/music/store.mjs host/plugin-catalog.json scripts/music-source-mcp.mjs',
      )
      await files(
        modules,
        'ipaddr.js/package.json quickjs-emscripten/package.json music-metadata/package.json',
      )
    } else {
      assert.equal(id, 'toolkit')
      await files(
        app,
        'index.html view.js catalog.json recorder.js tokens.css qr-service.mjs qr-worker.mjs QR_NOTICES.txt prompt-actions.mjs local-files.mjs image-bounds.mjs word-pdf.ps1 image-tools.js image-geometry.mjs',
      )
    }
    return { app, modules }
  }
  await assembleCandidate({
    root,
    runtime,
    prototype,
    prepareProduct: prepare,
    version: '1.0.0',
    electron: '45.2.3',
    revision: 'abcdef1',
  })
  await verifyChecksums(root)
  const sums = await source(path.join(root, 'SHA256SUMS.txt'))
  assert.match(sums, /resources\/app\/host\/assets-png\.mjs/)
  const lan = 'Music/resources/app/host/music-lan-server.mjs'
  await put(root, lan, '')
  await assert.rejects(checkFiles(root), /music-lan-server\.mjs/)
  await put(root, lan)
  for (const prefix of ['resources/app/host/toolkit-local/', 'Toolkit/resources/app/']) {
    for (const file of ['local-files.mjs', 'image-bounds.mjs', 'word-pdf.ps1']) {
      await put(root, prefix + file, '')
      await assert.rejects(checkFiles(root), (error) => error.message.includes(prefix + file))
      await put(root, prefix + file)
    }
  }
  assert.doesNotMatch(sums, /default_app\.asar|electron\.exe|Prompts\//)
  for (const file of ['FitBay.exe', 'Music/FitBay Music.exe', 'Toolkit/FitBay Toolkit.exe'])
    assert.equal(await source(path.join(root, file)), 'fixture')
  await put(
    root,
    'resources/app/workbench/index.html',
    '<script src="./assets/missing.js"></script><link href="./assets/b.css">',
  )
  await assert.rejects(checkFiles(root), /missing.js/)
})
