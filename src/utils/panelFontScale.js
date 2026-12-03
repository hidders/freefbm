// Text size of the Constraints tab's sentences and formulas (A− / A+ in its
// header, or ⌘+ / ⌘− / ⌘0 while the panel has focus), kept in localStorage.
import { useSyncExternalStore } from 'react'

const KEY = 'freefbm.constraints.fontScale'
export const FONT_SCALES = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2, 2.5]

const listeners = new Set()
let scale = (() => {
  try { const v = Number(localStorage.getItem(KEY)); return FONT_SCALES.includes(v) ? v : 1 } catch { return 1 }
})()

export function setPanelFontScale(v) {
  if (!FONT_SCALES.includes(v) || v === scale) return
  scale = v
  try { localStorage.setItem(KEY, String(v)) } catch { /* storage unavailable */ }
  for (const l of listeners) l()
}

// One step larger (dir > 0) or smaller (dir < 0); 0 goes back to 100%.
export function stepPanelFontScale(dir) {
  if (!dir) return setPanelFontScale(1)
  const i = FONT_SCALES.indexOf(scale)
  setPanelFontScale(FONT_SCALES[Math.max(0, Math.min(FONT_SCALES.length - 1, i + Math.sign(dir)))])
}

export function usePanelFontScale() {
  return useSyncExternalStore(l => { listeners.add(l); return () => listeners.delete(l) }, () => scale)
}

// Whether the keyboard focus is in a panel whose text this size applies to,
// so View › Zoom in / out / Reset (⌘= ⌘− ⌘0) resize its text instead of the diagram.
export function panelFontScaleFocused() {
  return !!document.activeElement?.closest?.('[data-font-scale]')
}

// Outside Electron the menu does not catch ⌘= ⌘− ⌘0, so the panel does.
export function onPanelFontScaleKey(e) {
  if (window.electronAPI || !(e.metaKey || e.ctrlKey)) return
  const dir = e.key === '=' || e.key === '+' ? 1 : e.key === '-' ? -1 : e.key === '0' ? 0 : null
  if (dir === null) return
  e.preventDefault(); e.stopPropagation()
  stepPanelFontScale(dir)
}
