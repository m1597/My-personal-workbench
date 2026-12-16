import { expect } from '@playwright/test'

export async function checkEditorWindow(page, label) {
  const caption = page.locator('.editor-caption')
  await expect(caption).toBeVisible()
  await expect(caption.getByRole('heading', { level: 1 })).toContainText(label)
  const geometry = await caption.evaluate((bar) => {
    const area = navigator.windowControlsOverlay?.getTitlebarAreaRect()
    const style = getComputedStyle(bar)
    const rect = bar.getBoundingClientRect()
    const heading = bar.querySelector('h1').getBoundingClientRect()
    return {
      height: rect.height,
      inside: rect.y >= 0 && heading.bottom <= rect.bottom && heading.right <= rect.right,
      drag: style.getPropertyValue('app-region') || style.getPropertyValue('-webkit-app-region'),
      reserved: area?.width && area.width < innerWidth && rect.right <= area.right + 1,
      overlay: navigator.windowControlsOverlay?.visible,
      scroll: document.body.scrollWidth - innerWidth,
    }
  })
  expect(geometry.height).toBe(40)
  expect(geometry.inside).toBe(true)
  expect(geometry.drag).toBe('drag')
  expect(geometry.scroll).toBeLessThanOrEqual(0)
  if (process.platform === 'win32') {
    expect(geometry.overlay).toBe(true)
    expect(geometry.reserved).toBe(true)
  }
}
