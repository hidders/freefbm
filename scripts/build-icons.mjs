// Builds the app icons in build/ from docs/logo/ (see docs/logo/README.md):
//   icon.svg        128–1024 px (macOS tile with margin), and build/icon.png
//   icon.svg        48–64 px without its margin and grid
//   icon-small.svg  16–32 px
// into build/icon.icns, build/icon.ico and build/icon.png. Needs Playwright's
// Chromium (preinstalled in the cloud container): node scripts/build-icons.mjs
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require('playwright')

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const logo = (f) => fs.readFileSync(path.join(root, 'docs', 'logo', f), 'utf-8')

const master = logo('icon.svg')
// Without margin or grid: the tile fills the image.
const noMargin = master
  .replace('viewBox="0 0 1024 1024"', 'viewBox="100 100 824 824"')
  .replace(/<g clip-path="url\(#c\)"[^>]*>.*?<\/g>/s, '')
const small = logo('icon-small.svg')

const sourceFor = (px) => (px <= 32 ? small : px <= 64 ? noMargin : master)

const browser = await chromium.launch()
const page = await browser.newPage({ deviceScaleFactor: 1 })
const cache = new Map()
async function png(px) {
  if (cache.has(px)) return cache.get(px)
  const svg = sourceFor(px).replace(/<svg /, `<svg width="${px}" height="${px}" `)
    .replace(/<svg ([^>]*?)width="1024" height="1024"/, '<svg $1')
  await page.setViewportSize({ width: px, height: px })
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`)
  const buf = await page.locator('svg').first().screenshot({ omitBackground: true })
  cache.set(px, buf)
  return buf
}

// ICNS: PNG entries, as the earlier icon.icns had them.
const ICNS = [['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024],
  ['ic11', 32], ['ic12', 64], ['ic13', 512], ['ic14', 1024]]
const entries = []
for (const [type, px] of ICNS) {
  const data = await png(px)
  const head = Buffer.alloc(8); head.write(type, 0, 'ascii'); head.writeUInt32BE(data.length + 8, 4)
  entries.push(Buffer.concat([head, data]))
}
const body = Buffer.concat(entries)
const icnsHead = Buffer.alloc(8); icnsHead.write('icns', 0, 'ascii'); icnsHead.writeUInt32BE(body.length + 8, 4)
fs.writeFileSync(path.join(root, 'build', 'icon.icns'), Buffer.concat([icnsHead, body]))

// ICO: PNG entries.
const ICO = [16, 24, 32, 48, 64, 128, 256]
const images = []
for (const px of ICO) images.push(await png(px))
const dir = Buffer.alloc(6 + 16 * ICO.length)
dir.writeUInt16LE(0, 0); dir.writeUInt16LE(1, 2); dir.writeUInt16LE(ICO.length, 4)
let offset = dir.length
ICO.forEach((px, i) => {
  const at = 6 + 16 * i
  dir.writeUInt8(px >= 256 ? 0 : px, at); dir.writeUInt8(px >= 256 ? 0 : px, at + 1)
  dir.writeUInt16LE(1, at + 4); dir.writeUInt16LE(32, at + 6)
  dir.writeUInt32LE(images[i].length, at + 8); dir.writeUInt32LE(offset, at + 12)
  offset += images[i].length
})
fs.writeFileSync(path.join(root, 'build', 'icon.ico'), Buffer.concat([dir, ...images]))

fs.writeFileSync(path.join(root, 'build', 'icon.png'), await png(1024))
await browser.close()
console.log('build/icon.icns, build/icon.ico, build/icon.png written')
