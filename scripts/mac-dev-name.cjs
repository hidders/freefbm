// macOS, development only: the Dock and the menu bar name the app after the
// bundle it runs in, which under `npm run dev` is node_modules' own
// Electron.app, so they say "Electron" (app.setName does not reach them, and
// the Dock's hover text is the bundle's file name, not CFBundleName). This
// renames that bundle to FreeFBM.app, sets the names in its Info.plist, and
// points the electron package's path.txt at it; `npm run dev` runs it first
// (predev). A packaged app has the right name from electron-builder.
// It does nothing on other systems, when Electron is not installed, or when the
// bundle is already renamed. `npm install` may unpack a fresh Electron.app; the
// next `npm run dev` renames that one.
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const NAME = 'FreeFBM'

if (process.platform !== 'darwin') process.exit(0)

let pkg
try {
  pkg = path.dirname(require.resolve('electron/package.json'))
} catch { process.exit(0) }
const dist = path.join(pkg, 'dist')
const original = path.join(dist, 'Electron.app')
const renamed = path.join(dist, `${NAME}.app`)
const pathTxt = path.join(pkg, 'path.txt')
const exe = `${NAME}.app/Contents/MacOS/Electron`

let changed = false

if (fs.existsSync(original)) {
  // A fresh Electron.app (after npm install) replaces an older renamed copy.
  if (fs.existsSync(renamed)) fs.rmSync(renamed, { recursive: true, force: true })
  fs.renameSync(original, renamed)
  changed = true
}
if (!fs.existsSync(renamed)) process.exit(0)

let current = ''
try { current = fs.readFileSync(pathTxt, 'utf-8') } catch { /* written below */ }
if (current !== exe) { fs.writeFileSync(pathTxt, exe); changed = true }

const plist = path.join(renamed, 'Contents', 'Info.plist')
if (fs.existsSync(plist)) {
  let out = fs.readFileSync(plist, 'utf-8')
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
  if (changed) fs.writeFileSync(plist, out)
}

if (!changed) process.exit(0)

// Launch Services caches bundle names; ask it to read this one again.
try {
  execFileSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',
    ['-f', renamed], { stdio: 'ignore' })
} catch { /* the Dock picks the name up on a later start */ }
console.log(`Development Electron.app renamed to ${NAME}.app (Dock and menu bar).`)
