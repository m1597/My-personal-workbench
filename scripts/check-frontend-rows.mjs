import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const css = (path) => readFileSync(new URL('../' + path + '.css', import.meta.url), 'utf8')
const host = ['tokens', 'componentTheme', 'global', 'appearance']
  .map((name) => css('src/renderer/src/styles/' + name))
  .join('\n')
const music = ['song-row', 'search', 'style']
  .map((name) => css('components/music/' + name))
  .join('\n')

// ToolkitPanel injects both sheets inside a shadow root. Only the host supplies tokens.
const fixture = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>${host}\n${music}</style>
<section class="toolkit-panel">
  <template shadowrootmode="open">
    <style>${css('components/toolkit/style')}\n${css('components/toolkit/home')}</style>
    <main id="app"><div class="tools-surface"><section class="primary-tools">
      <div class="tool-row" data-tool="launcher">
        <span class="badge">↗</span>
        <div class="tool-text"><strong>快速启动</strong><small>启动应用或定位指定目录中的文件</small></div>
        <button>搜索</button>
      </div>
    </section></div></main>
  </template>
</section>
<div class="music-shell">
  <div class="local-library"><ul><li class="library-row" tabindex="0" data-song-row>
    <span>1</span><span>本地音乐</span>
  </li></ul></div>
  <div class="lx-panel"><ul style="padding:0"><li class="search-recording" tabindex="0" data-song-row>
    <span></span><span>♫</span><strong class="search-track">在线搜索结果</strong><span>03:24</span>
    <div class="search-result-actions"></div>
  </li></ul></div>
</div>
<script>
const tools = document.querySelector('.toolkit-panel').shadowRoot
const font = tag => getComputedStyle(tools.querySelector(tag)).fontSize
const sizes = ['small', 'standard', 'large'].map(size => {
  document.documentElement.dataset.workbenchSize = size
  const row = tools.querySelector('.tool-row')
  return [font('strong'), font('small'), font('button'), row.scrollWidth <= row.clientWidth]
})
function ring(element) {
  element.focus()
  const style = getComputedStyle(element)
  const ring = [style.outlineColor, style.outlineStyle, style.outlineWidth].join(' ')
  return [element.matches(':focus-visible'), ring, style.outlineOffset]
}
const focus = [tools.querySelector('button'), ...document.querySelectorAll('[data-song-row]')].map(ring)
parent.document.querySelector('pre').textContent = JSON.stringify({ width: innerWidth, sizes, focus })
</script>`

function measure(width, screenshot) {
  const dir = mkdtempSync(join(tmpdir(), 'fitbay-rows-'))
  try {
    const page = join(dir, 'rows.html')
    const srcdoc = fixture.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    writeFileSync(
      page,
      `<!doctype html><body style="margin:0;background:#202227">
      <pre hidden></pre><iframe style="display:block;margin:auto;border:0" width="${width}" height="320" srcdoc="${srcdoc}"></iframe>`,
    )
    const args = [
      '--headless',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-extensions',
      '--mute-audio',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--user-data-dir=' + join(dir, 'profile'),
      '--window-size=720,330',
      screenshot ? '--screenshot=' + screenshot : '--dump-dom',
      pathToFileURL(page).href,
    ]
    const html = execFileSync(chrome, args, {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 20000,
      stdio: 'pipe',
    })
    if (screenshot) return
    const match = html.match(/<pre hidden="">(\{.*?\})<\/pre>/)
    assert.ok(match, 'Missing row measurements')
    return JSON.parse(match[1])
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}

if (process.argv.includes('--screenshot')) {
  mkdirSync('tmp/frontend-round2', { recursive: true })
  measure(360, resolve('tmp/frontend-round2/rows.png'))
}
const ring = 'rgb(128, 186, 255) solid 2px'
for (const width of [320, 360, 640]) {
  const actual = measure(width)
  assert.deepEqual(actual, {
    width,
    sizes: [
      ['15px', '11px', '13px', true],
      ['16px', '12px', '14px', true],
      ['18px', '14px', '16px', true],
    ],
    focus: [
      [true, ring, '2px'],
      [true, ring, '-2px'],
      [true, ring, '-2px'],
    ],
  })
  console.log(`PASS Toolkit and Music CSS fixture at ${width}px`)
}
