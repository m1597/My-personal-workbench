import { build } from 'vite'
import path from 'node:path'
import { mkdir, readFile, writeFile, cp } from 'node:fs/promises'

// Keep the decoder out of both startup bundles. Only the worker imports ZXing.
export async function buildToolkitQr(outDir) {
  await mkdir(outDir, { recursive: true })
  await cp('components/toolkit/qr-service.mjs', path.join(outDir, 'qr-service.mjs'))
  await build({
    configFile: false,
    logLevel: 'error',
    build: {
      outDir,
      emptyOutDir: false,
      target: 'es2022',
      lib: {
        entry: 'components/toolkit/qr-worker.mjs',
        formats: ['es'],
        fileName: () => 'qr-worker.mjs',
      },
      rolldownOptions: {
        treeshake: { moduleSideEffects: false },
        external: ['node:worker_threads'],
      },
    },
  })
  const notices = ['FitBay QR reader. Bundled and tree-shaken from the following packages.']
  for (const name of ['@zxing/library', 'ts-custom-error']) {
    const dir = path.resolve('node_modules', name)
    const pkg = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'))
    notices.push(
      name +
        '@' +
        pkg.version +
        ' · ' +
        pkg.license +
        ' · ' +
        (pkg.repository.url ?? pkg.repository),
      await readFile(path.join(dir, 'LICENSE'), 'utf8'),
    )
  }
  await writeFile(path.join(outDir, 'QR_NOTICES.txt'), notices.join('\n\n'))
}
