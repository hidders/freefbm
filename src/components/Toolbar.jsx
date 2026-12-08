import React, { useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useOrmStore, useOrmStoreIgnoring } from '../store/ormStore'
import { triggerPdfExport } from '../utils/pdfExport'
import { newModel, openModel, saveModel, fileLabel } from '../utils/fileActions'
import { LANGUAGES } from '../verbalisation/languages/index.js'
import { baseOf, modelLanguages } from '../store/viewLanguage.js'
import { LogoMark, Wordmark } from './Logo'
import { zoomPercent } from '../utils/viewScale.js'

const isElectron = typeof window !== 'undefined' && !!window.electronAPI
const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform)

// Defined at module level so their identity is stable across Toolbar re-renders.
// Defining components inside a parent component causes React to unmount+remount
// them on every parent re-render, which breaks in-progress click events.
function Btn({ label, title, active, onClick, disabled = false }) {
  return (
    <button title={title} onClick={disabled ? undefined : onClick} style={{
      padding: '5px 11px', fontSize: 12,
      background: active ? 'var(--accent)' : 'var(--bg-raised)',
      color: active ? '#fff' : disabled ? 'var(--ink-muted)' : 'var(--ink-2)',
      border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
      borderRadius: 4, fontFamily: 'var(--font-ui)',
      cursor: disabled ? 'not-allowed' : 'pointer',
      opacity: disabled ? 0.45 : 1,
      transition: 'all 0.12s', whiteSpace: 'nowrap',
    }}
    onMouseEnter={e => { if (!active && !disabled) e.currentTarget.style.borderColor = 'var(--border-dark)' }}
    onMouseLeave={e => { if (!active && !disabled) e.currentTarget.style.borderColor = 'var(--border)' }}
    >{label}</button>
  )
}

function Divider() {
  return <div style={{ width: 1, height: 20, background: 'var(--border-soft)', margin: '0 4px' }}/>
}

const selectStyle = (highlight) => ({
  fontSize: 12, padding: '4px 6px', borderRadius: 4, fontFamily: 'var(--font-ui)', cursor: 'pointer',
  border: `1px solid ${highlight ? 'var(--accent)' : 'var(--border)'}`,
  background: highlight ? 'var(--accent)' : 'var(--bg-raised)',
  color: highlight ? '#fff' : 'var(--ink-2)',
})

// The language the model is shown in. A model in one language shows only a
// button to add another; with more, a menu switches between them. The
// switch stands out while the model is shown in another language than its
// own (the base language), and then offers to make that language the
// model's own.
function LanguageSwitch() {
  const state = useOrmStore(useShallow(s => ({ objectTypes: s.objectTypes, facts: s.facts, languages: s.languages, viewLanguage: s.viewLanguage, baseLanguage: s.baseLanguage })))
  const setViewLanguage = useOrmStore(s => s.setViewLanguage)
  const addLanguage = useOrmStore(s => s.addLanguage)
  const setBaseLanguage = useOrmStore(s => s.setBaseLanguage)
  const base = baseOf(state)
  const nameOf = (id) => LANGUAGES.find(l => l.id === id)?.label ?? id
  const [adding, setAdding] = useState(false)
  const langs = modelLanguages(state, LANGUAGES)
  const others = LANGUAGES.filter(l => !langs.includes(l))
  const label = (l) => l.id === base ? `${l.label} (model language)` : l.label

  if (adding) {
    return (
      <select autoFocus value="" style={selectStyle(false)} title="Add a language to show and edit the model in"
        onChange={e => { setAdding(false); if (e.target.value) addLanguage(e.target.value) }}
        onBlur={() => setAdding(false)}
        onKeyDown={e => { if (e.key === 'Escape') setAdding(false) }}>
        <option value="">Add language…</option>
        {others.map(l => <option key={l.id} value={l.id}>{l.label}</option>)}
      </select>
    )
  }
  if (langs.length < 2) {
    return others.length ? <Btn label="🌐" title="Add a language to show and edit the model in" onClick={() => setAdding(true)}/> : null
  }
  const away = state.viewLanguage !== base
  return (
    <select value={state.viewLanguage} style={selectStyle(away)}
      title={away ? `Shown in ${nameOf(state.viewLanguage)}; the model's own language is ${nameOf(base)}`
        : 'Language the names, readings and sentences are shown in'}
      onChange={e => e.target.value === '+' ? setAdding(true) : e.target.value === '!base' ? setBaseLanguage(state.viewLanguage) : setViewLanguage(e.target.value)}>
      {langs.map(l => <option key={l.id} value={l.id}>🌐 {label(l)}</option>)}
      {others.length > 0 && <option value="+">Add language…</option>}
      {away && <option value="!base">Make {nameOf(state.viewLanguage)} the model language</option>}
    </select>
  )
}

export default function Toolbar() {
  const storeRef = useRef(null)
  storeRef.current = useOrmStoreIgnoring('pan')

  // Read from ref inside handlers so we always get current state.
  const store = () => storeRef.current

  const handleNew = () => newModel()
  const handleOpen = () => openModel()
  const handleSave = () => saveModel()
  const handleExportPdf = () => triggerPdfExport(store())

  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 5,
      padding: '6px 14px',
      paddingLeft: isMac ? 80 : 14,
      flexShrink: 0,
      background: 'var(--bg-surface)',
      borderBottom: '1px solid var(--border-soft)',
      WebkitAppRegion: 'drag',
    }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6, marginRight: 8,
        WebkitAppRegion: 'drag', userSelect: 'none' }}>
        <LogoMark size={26}/>
        <Wordmark size={22}/>
      </span>

      <div style={{ display: 'flex', gap: 4, WebkitAppRegion: 'no-drag' }}>
        <Btn label="＋ New"   title="New model"  onClick={handleNew}/>
        {isElectron && <Btn label="📂 Open" title="Open"   onClick={handleOpen}/>}
        {isElectron && <Btn label="💾 Save" title={isMac ? 'Save (⌘S)' : 'Save (Ctrl+S)'} onClick={handleSave}/>}
        {isElectron && <Btn label="⎙ PDF" title="Export diagram as PDF (⌘⇧E)" onClick={handleExportPdf}/>}
      </div>

      <Divider/>

      {/* The open file; • while it has unsaved changes. After the buttons, so
          a longer or shorter name does not move them. */}
      <span title={storeRef.current.filePath || (storeRef.current.importedFrom ? `Imported from ${storeRef.current.importedFrom}` : 'Not saved yet')}
        style={{ fontSize: 12, color: 'var(--ink-2)', fontFamily: 'var(--font-ui)', whiteSpace: 'nowrap',
          overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0, maxWidth: 360, marginLeft: 4, userSelect: 'none' }}>
        {fileLabel(storeRef.current)}{storeRef.current.isDirty && <span style={{ color: 'var(--danger)' }}> •</span>}
      </span>

      <div style={{ flex: 1 }}/>

      <div style={{ display: 'flex', alignItems: 'center', WebkitAppRegion: 'no-drag', marginRight: 8 }}>
        <LanguageSwitch/>
      </div>

      <div style={{ display: 'flex', gap: 4, alignItems: 'center', WebkitAppRegion: 'no-drag' }}>
        <Btn label="−" title="Zoom out" onClick={() => store().zoomBy(-0.1)}/>
        <span style={{ fontSize: 11, color: 'var(--ink-muted)', minWidth: 38, textAlign: 'center' }}>
          {zoomPercent(storeRef.current.zoom)}%
        </span>
        <Btn label="+" title="Zoom in" onClick={() => store().zoomBy(0.1)}/>
        <Btn label="⊡" title="Reset view" onClick={() => store().resetView()}/>
      </div>
    </div>
  )
}
