import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const styles = new URL('../src/renderer/src/styles/', import.meta.url)
const links = ['tokens', 'componentTheme', 'global', 'appearance']
  .map((name) => `<link rel="stylesheet" href="${styles}${name}.css">`)
  .join('\n')

// Mimic the settings selectors only. Fluent draws its own focus on category buttons.
const fixture = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src file: 'unsafe-inline'; script-src 'unsafe-inline'">
${links}
<div class="settings-body">
  <nav data-expanded="false">
    <button class="fui-Button category-toggle">Categories</button>
    <button class="fui-Button category-link" aria-current="page">Appearance</button>
  </nav>
  <article class="settings-content"><h2>Appearance</h2></article>
</div>
<button id="custom">Action</button><input type="range">
<div style="font-size:1px"><span></span></div>
<script>
window.onload = () => {
  const root = document.documentElement
  const css = selector => getComputedStyle(document.querySelector(selector))
  const visible = selector => document.querySelector(selector).checkVisibility({
    visibilityProperty: true, opacityProperty: true,
  })
  const result = {
    width: innerWidth,
    colors: [css('html').backgroundColor, css('html').color, css('.category-link').color],
    direction: css('.settings-body').flexDirection,
    toggle: visible('.category-toggle'),
    collapsedLink: visible('.category-link'),
  }
  document.querySelector('nav').dataset.expanded = 'true'
  result.expandedLink = visible('.category-link')
  result.focus = ['#custom', 'input'].map(selector => {
    const element = document.querySelector(selector)
    element.focus()
    const style = css(selector)
    return [element.matches(':focus-visible'), style.outlineStyle, style.outlineWidth, style.outlineColor]
  })
  const probe = document.querySelector('span')
  for (const size of ['small', 'standard', 'large']) {
    root.dataset.workbenchSize = size
    result[size] = ['caption', 'control', 'body', 'heading', 'empty', 'title'].map(key => {
      probe.style.fontSize = 'var(--font-size-' + key + ')'
      return css('span').fontSize
    })
    result[size].push(css('html').fontSize, css('h2').fontSize)
  }
  parent.document.querySelector('pre').textContent = JSON.stringify(result)
}
</script>`

function check(width, narrow) {
  const dir = mkdtempSync(join(tmpdir(), 'fitbay-fluent-'))
  try {
    const page = join(dir, 'settings.html')
    // Chrome's outer window includes platform-dependent borders.
    const srcdoc = fixture.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
    writeFileSync(
      page,
      `<pre></pre><iframe width="${width}" height="700" srcdoc="${srcdoc}"></iframe>`,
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
      '--window-size=1200,800',
      '--dump-dom',
      pathToFileURL(page).href,
    ]
    const html = execFileSync(chrome, args, {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 20000,
      stdio: 'pipe',
    })
    const match = html.match(/<pre>(\{.*?\})<\/pre>/)
    assert.ok(match, 'Chrome did not return settings measurements')
    const actual = JSON.parse(match[1])
    assert.equal(actual.width, width)
    const accent = 'rgb(128, 186, 255)'
    assert.deepEqual(actual.colors, ['rgb(32, 34, 39)', 'rgb(231, 233, 238)', accent])
    assert.equal(actual.direction, narrow ? 'column' : 'row')
    assert.equal(actual.toggle, narrow)
    assert.equal(actual.collapsedLink, !narrow)
    assert.equal(actual.expandedLink, true)
    for (const ring of actual.focus) assert.deepEqual(ring, [true, 'solid', '2px', accent])
    for (const [size, offset] of Object.entries({ small: -1, standard: 0, large: 2 })) {
      const expected = [12, 13, 14, 16, 18, 24, 14, 24].map((px) => px + offset + 'px')
      assert.deepEqual(actual[size], expected, size)
    }
    console.log(`PASS Fluent CSS fixture at ${width}px`)
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  }
}

check(1000, true)
check(1001, false)
