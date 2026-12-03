// macOS, development only: the Dock and the menu bar take the app's name from
// the bundle it runs in, which under `npm run dev` is node_modules' own
// Electron.app, so they say "Electron" (app.setName does not reach them). This
// renames that bundle to FreeFBM in its Info.plist; `npm run dev` runs it
// first (predev). A packaged app has the right name from electron-builder.
// It does nothing on other systems, when Electron is not installed, or when the
// bundle is already renamed.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const NAME = 'FreeFBM'

if (process.platform !== 'darwin') process.exit(0)

let bundle
try {
  bundle = path.join(path.dirname(require.resolve('electron/package.json')), 'dist', 'Electron.app')
} catch { process.exit(0) }
const plist = path.join(bundle, 'Contents', 'Info.plist')
if (!fs.existsSync(plist)) process.exit(0)

const text = fs.readFileSync(plist, 'utf-8')
let changed = false
let out = text
for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
  const re = new RegExp(`(<key>${key}</key>\\s*<string>)([^<]*)(</string>)`)
  if (re.test(out)) {
    out = out.replace(re, (m, a, v, b) => {
      if (v === NAME) return m
      changed = true
      return a + NAME + b
    })
  } else {
    // No such key yet: add it before the closing </dict> of the top level.
    const at = out.lastIndexOf('</dict>')
    if (at < 0) continue
    out = `${out.slice(0, at)}\t<key>${key}</key>\n\t<string>${NAME}</string>\n${out.slice(at)}`
    changed = true
  }
}
if (!changed) process.exit(0)

fs.writeFileSync(plist, out)
// Launch Services caches bundle names; ask it to read this one again.
try {
  execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
    ['-f', bundle], { stdio: 'ignore' })
} catch { /* the Dock picks the name up on a later start */ }
console.log(`Development Electron.app renamed to ${NAME} (Dock and menu bar).`)
