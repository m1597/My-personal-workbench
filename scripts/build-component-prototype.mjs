import { buildToolkitQr } from './build-toolkit-qr.mjs'
import { buildToolkitRecorder } from './build-toolkit-recorder.mjs'
import { build } from 'vite'
import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { buildSongPath } from './build-song-path.mjs'
import { candidateMode, checkPrerequisites, buildCandidate } from './build-windows-candidate.mjs'
const candidate = candidateMode(process.argv.slice(2))
if (candidate) {
  await checkPrerequisites(process.platform, process.arch)
  await mkdir('.cache', { recursive: true })
}
const root = candidate ? await mkdtemp('.cache/windows-candidate-') : 'dist/component-prototype'
// Finish the isolated canvas bundle before Vite builds the larger component graphs.
if (!process.argv.includes('--skip-dev-components')) {
  const { buildWorkflow } = await import('./build-workflow.mjs')
  await buildWorkflow(root + '/workflow')
  await mkdir(root + '/assets', { recursive: true })
  for (const file of ['index.html', 'style.css', 'app.js', 'library.mjs'])
    await cp('components/assets/' + file, root + '/assets/' + file)
  await cp('src/renderer/src/styles/tokens.css', root + '/assets/tokens.css')
  await cp('src/renderer/src/styles/editorWindow.css', root + '/assets/editorWindow.css')
}
for (const name of ['host', 'component', 'workbench'])
  await mkdir(`${root}/${name}`, { recursive: true })
await cp('examples/component-host', `${root}/host`, {
  recursive: true,
  filter: (file) => !/(?:^|[\\/])plugins$/.test(file),
})
await cp('components/toolkit/model.mjs', `${root}/host/prompt-model.mjs`)
await buildToolkitQr(`${root}/host/toolkit-local`)
for (const file of ['local-files.mjs', 'image-bounds.mjs', 'word-pdf.ps1'])
  await cp('components/toolkit/' + file, `${root}/host/toolkit-local/${file}`)
await cp('src/renderer/public/fitbay.png', `${root}/host/fitbay.png`)
await mkdir(`${root}/host/music`, { recursive: true })
for (const f of [
  'offline-source.mjs',
  'store.mjs',
  'local-files.mjs',
  'albums.mjs',
  'library-worker.mjs',
  'local-library.mjs',
])
  await cp('components/music/' + f, `${root}/host/music/${f}`)
await buildToolkitRecorder(root + '/toolkit-recorder')
for (const [source, output] of [
  ['examples/sample-component', 'component'],
  ['components/music', 'music'],
  ['components/prompts', 'prompts'],
]) {
  if (candidate && output !== 'music') continue
  await build({
    configFile: false,
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      outDir: `${root}/${output}`,
      emptyOutDir: true,
      rolldownOptions: {
        onwarn(warning, warn) {
          // This is a client-only Electron view; React server directives have no role here.
          if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('use client'))
            return
          warn(warning)
        },
      },
      lib: {
        entry: `${source}/component.tsx`,
        formats: ['es'],
        fileName: () => 'component.js',
        cssFileName: 'component',
      },
    },
  })
  for (const file of ['index.html', 'component.json'])
    await cp(`${source}/${file}`, `${root}/${output}/${file}`)
  if (output === 'music') {
    await cp('node_modules/pinyin-pro/LICENSE', `${root}/music/pinyin-pro-LICENSE.txt`)
    for (const name of ['default-cover.png', 'default-artist.webp']) {
      await cp(`${source}/${name}`, `${root}/music/${name}`)
    }
  }
}
await cp('out/renderer', `${root}/workbench`, { recursive: true })
const catalogPath = `${root}/host/plugin-catalog.json`
const catalog = JSON.parse(await readFile(catalogPath, 'utf8'))
catalog.push(await buildSongPath(root))
await writeFile(catalogPath, JSON.stringify(catalog))
await writeFile(
  `${root}/host/package.json`,
  JSON.stringify(
    {
      name: 'component-host-prototype',
      version: JSON.parse(await readFile('package.json', 'utf8')).version,
      revision:
        spawnSync('git', ['rev-parse', '--short', 'HEAD'], {
          encoding: 'utf8',
          windowsHide: true,
        }).stdout?.trim() || undefined,
      type: 'module',
      main: 'main.mjs',
    },
    null,
    2,
  ),
)
if (candidate) {
  const { prepareProduct } = await import('./prepare-package.mjs')
  await buildCandidate(root, prepareProduct)
} else {
  console.log(
    '独立部署目录：dist/component-prototype/{host,component,music,workbench}；宿主使用项目已安装的 Electron，不是自包含安装包。',
  )
}
