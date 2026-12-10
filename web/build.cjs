// Adapt the actual Next export without resolving its historical toolchain.
// Every edit must match exactly; an upstream update requires a reviewed port.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const revision = '2894dcbf56d2eca8d3cae2b1ae183f51724b5db6'
const upstream = process.env.ORG_ROAM_UI_UPSTREAM || path.resolve(__dirname, '../../org-roam-ui')
const git = (...args) => execFileSync('git', ['-C', upstream, ...args], { maxBuffer: 16 << 20 })
const tree = `${revision}:out`
const files = new Map(
  git('ls-tree', '-rz', tree)
    .toString()
    .split('\0')
    .filter(Boolean)
    .map((row) => {
      const [meta, name] = row.split('\t')
      return [name, git('cat-file', 'blob', meta.split(' ')[2])]
    }),
)
function edit(name, before, after, count = 1) {
  const parts = files.get(name).toString().split(before)
  if (parts.length !== count + 1) throw Error(`Unexpected ${name}: ${before.slice(0, 65)}`)
  files.set(name, parts.join(after))
}
const chunks = '_next/static/chunks/'
const page = chunks + 'pages/index-f97770bc257e872f8c86.js'
const bridge = fs.readFileSync(path.join(__dirname, 'util/bridge.js'), 'utf8')
edit(
  page,
  '"use strict";t.r(n)',
  `"use strict";const bridge=(function(module){${bridge}\nreturn module.exports})({});t.r(n)`,
)
edit(page, '"ws://localhost:35903"', 'bridge.socketUrl(window.location)')
for (const id of ['L', 'x'])
  edit(
    page,
    `fetch("http://localhost:35901/node/".concat(${id}))`,
    `fetch(bridge.noteUrl(${id}),{cache:"no-store"})`,
  )
edit(page, 'x=encodeURIComponent(encodeURIComponent(i.id))', 'x=i.id')
edit(page, 'encodeURIComponent(encodeURIComponent(null===(n=o[L])||void 0===n?void 0:n.file));', '')
// Replace the entire OrgImage bridge, including upstream's external-image branch.
const image = files
  .get(page)
  .toString()
  .match(/jn=function\(e\)\{.{1,900}?\},vn=t\(14578\)/)
edit(page, '(jn,{src:n,file:', '(jn,{src:bridge.parsedImageSrc(n,O),file:')
if (!image || !image[0].includes('http://localhost:35901/img/'))
  throw Error('OrgImage not recognized')
edit(
  page,
  image[0],
  'jn=function(e){var url=bridge.imageUrl(e.src,e.file);return url?(0,re.jsx)(d.Container,{my:4,position:"relative",children:(0,re.jsx)("img",{alt:"",src:url})}):null},vn=t(14578)',
)
for (const [label, count] of [
  ['Open in Emacs', 2],
  ['Follow Emacs by...', 1],
  ['Emacs node', 1],
  ['Connection with Emacs established', 1],
])
  edit(page, label, label.replace('Emacs', 'Neovim'), count)

// Only offer Preview when it would change the displayed note.
edit(page, 'scope:j,target:$e,background:', 'scope:j,target:$e,previewNodeId:we?.id,background:')
edit(
  page,
  '(0,re.jsx)(A.sN,{icon:(0,re.jsx)(V.ViewIcon,{}),onClick:function(){u(r)},children:"Preview"})',
  'r&&r.id!==e.previewNodeId&&(0,re.jsx)(A.sN,{icon:(0,re.jsx)(V.ViewIcon,{}),onClick:function(){u(r)},children:"Preview"})',
)

// Keep the theme list scrollable independently of the settings panel.
edit(
  page,
  'minW:10,zIndex:"popover",bgColor:"gray.200",children:[(0,re.jsx)(A.sN,{onClick:function(){return""},justifyContent:"space-between",alignItems:"center",display:"flex",children:(0,re.jsx)(d.Box,{height:6,width:6})}),Object.keys(It.n)',
  'minW:10,maxH:"min(40vh, 18rem)",overflowY:"auto",overscrollBehaviorY:"contain",zIndex:"popover",bgColor:"gray.200",children:[Object.keys(It.n)',
)

// The umbrella graph dependency registers VR-only A-Frame plugins on import.
// Remove these side effects and their standalone chunk, not the 2D/3D renderers.
const vr = 'd25bd147-2c59edc357c0e2372258.js'
edit(chunks + '879-09bfd8a9d59d1f41b6f4.js', '(r(75569),r(60401),r(31359),r(44858))', 'r(44858)')
edit(page, ',573,446,879,', ',573,879,')
edit('index.html', `<script src="/${chunks}${vr}" defer=""></script>`, '')
edit('_next/static/6Q3_SCUKl8zGqWimdcq8f/_buildManifest.js', `"static/chunks/${vr}",`, '')
files.delete(chunks + vr)
// No external font provider is used. Disable Next's remote font optimizer.
edit(
  chunks + 'main-80dde85f3cea1551bba1.js',
  '["https://fonts.googleapis.com/css","https://use.typekit.net/"].some((function(t){return e.props.href.startsWith(t)}))',
  'false',
)
files.delete('sw.js')
files.delete('workbox-ea903bce.js')
const notices = 'THIRD-PARTY-NOTICES.txt'
files.set(notices, fs.readFileSync(path.join(__dirname, 'public', notices)))
const out = path.join(__dirname, 'out')
// All input/patch checks finish before replacing the generated directory.
fs.rmSync(out, { recursive: true, force: true })
for (const [name, data] of files) {
  const dest = path.join(out, name)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, data)
}
console.log(`Built ${files.size} assets from ${revision}.`)
