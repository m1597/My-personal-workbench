import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const { expo } = JSON.parse(readFileSync(new URL('../app.json', import.meta.url)))

test('pair links and local networking on both platforms', () => {
  assert.equal(expo.scheme, 'fitbaymusic')
  assert.ok(expo.plugins.includes('./plugins/withMusicLan.cjs'))
  assert.ok(expo.ios.infoPlist.NSLocalNetworkUsageDescription)
  const ats = expo.ios.infoPlist.NSAppTransportSecurity
  assert.ok(ats.NSAllowsLocalNetworking)
  assert.ok(!ats.NSAllowsArbitraryLoads)
})
test('the player does not need broad storage, overlay or microphone access', () => {
  for (const permission of [
    'RECORD_AUDIO',
    'READ_EXTERNAL_STORAGE',
    'WRITE_EXTERNAL_STORAGE',
    'SYSTEM_ALERT_WINDOW',
  ]) {
    assert.ok(
      expo.android.blockedPermissions.includes('android.permission.' + permission),
      permission,
    )
  }
  assert.equal(expo.android.allowBackup, false)
})
test('mobile release metadata stays in sync and can upgrade the LAN test build', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url)))
  assert.equal(expo.version, pkg.version)
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[''].version, pkg.version)
  assert.ok(expo.android.versionCode > 2)
  assert.equal(expo.android.package, 'app.fitbay.music')
})
