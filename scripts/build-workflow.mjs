import { createRequire } from 'node:module'
import { access, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../components/workflow')
const require = createRequire(join(root, 'package.json'))

export async function buildWorkflow(outDir) {
  const pkg = require('./package.json')
  for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
    await access(join(root, 'node_modules', name, 'package.json')).catch(() => {
      throw Error('请先执行 npm ci --prefix components/workflow --ignore-scripts --include=dev')
    })
  }
  const { build, stop } = require('esbuild')
  const dir = resolve(outDir)
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: ['app.jsx'],
    outfile: join(dir, 'workflow.js'),
    bundle: true,
    minify: true,
    metafile: true,
    format: 'iife',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  }).finally(stop)
  const packages = new Set()
  for (const input of Object.keys(metafile.inputs)) {
    const name = input.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1]
    if (name) packages.add(name)
  }
  const notices = []
  for (const name of [...packages].sort()) {
    const path = join(root, 'node_modules', name)
    const license = (await readdir(path)).find((file) => /^license(\.md|\.txt)?$/i.test(file))
    if (!license) throw Error(`缺少依赖许可 ${name}`)
    notices.push(`${name}\n${await readFile(join(path, license), 'utf8')}`)
  }
  await writeFile(join(dir, 'THIRD-PARTY-NOTICES.txt'), notices.join('\n\n'))
  await writeFile(
    join(dir, 'index.html'),
    `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>工作流 · FitBay</title>
<link rel="stylesheet" href="./workflow.css">
<script defer src="./workflow.js"></script></head>
<body><div id="root"></div></body></html>`,
  )
}
