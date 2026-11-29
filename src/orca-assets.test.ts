import { existsSync } from 'node:fs'
import { assert, test } from 'orca/testing'
import { orcaAssets, readIcon } from './orca-assets'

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
  assert.deepEqual(assets.unreadable, [], 'Orca drew an icon in a way readIcon does not follow; see ORCA-SYNC.md')
})

test('icons are rebuilt from the component source without running it', () => {
  const source = 'function x(e){let t=(0,d.c)(9),{size:n,className:r}=e,i=n===void 0?14:n,a=y.useId(),o;' +
    'if(t[0]!==a){o=a.replace(e,``)}let s=`${o}-g`,c;t[1]===Symbol.for(`react.memo_cache_sentinel`)?' +
    '(c=(0,p.jsx)(`path`,{fill:`url(#${s})`,d:`M0 0h1`}),t[1]=c):c=t[1];let u;return t[2]!==i?' +
    '(u=(0,p.jsxs)(`svg`,{width:i,height:i,viewBox:`0 0 1 1`,"aria-hidden":!0,className:r,style:{borderRadius:2},children:[c]}),t[2]=u):u=t[2],u}'
  assert.deepEqual(readIcon(source, { size: 16 }), { tag: 'svg', props: { width: 16, height: 16, viewBox: '0 0 1 1', 'aria-hidden': true,
    className: undefined, style: { borderRadius: 2 }, children: [{ tag: 'path', props: { fill: 'url(#agent-g)', d: 'M0 0h1' } }] } })
})
