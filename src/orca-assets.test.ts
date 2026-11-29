import { existsSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import { orcaAssets } from './orca-assets'

const installed = '/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets'

test('reads Orca’s own agent marks, names and adoption table from the installed app', () => {
  if (!existsSync(installed)) return
  const assets = orcaAssets(installed)
  assert.ok(assets, 'Orca changed the code orca-assets.ts reads; see ORCA-SYNC.md')
  assert.match(assets.svgs.codex, /^<svg[^>]*fill="currentColor"/)
  assert.match(assets.svgs.claude, /^<svg/)
  assert.match(assets.images.grok, /^data:image\//)
  assert.equal(assets.labels.codex, 'Codex')
  assert.deepEqual(assets.chatAdopters.opencode2, ['opencode2', 'opencode'])
  assert.match(assets.letter, /\{letter\}/)
})
