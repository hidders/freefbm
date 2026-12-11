const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron')
const path = require('path')
const fs = require('fs')

const isDev = !app.isPackaged

// The app's name in menus and dialogs. In development the Dock and the menu bar
// read it from node_modules' Electron.app, which scripts/mac-dev-name.cjs
// renames (npm run dev runs it first).
app.setName('FreeFBM')

// The app icon (docs/logo/). A packaged app has it from electron-builder; in
// development the window (Windows, Linux) and the Dock (macOS) take it from
// build/ so it does not show Electron's own.
const devIcon = path.join(__dirname, '..', 'build', 'icon.png')
const hasDevIcon = isDev && fs.existsSync(devIcon)

let mainWin = null

function createWindow() {
  const win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 960, minHeight: 640,
    ...(hasDevIcon && process.platform !== 'darwin' ? { icon: devIcon } : {}),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    backgroundColor: '#0d0f0e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false,
    },
  })

  if (isDev) {
    win.loadURL('http://localhost:5173')
    win.webContents.openDevTools()
  } else {
    win.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'))
  }

  buildMenu(win)
  guardUnsaved(win)
  mainWin = win
  win.on('closed', () => { if (mainWin === win) { mainWin = null; filesReady = null } })
  return win
}

// Model files the operating system asks the app to open: a double-click on a
// .ffbm file (the installer registers the type, package.json build
// fileAssociations), Open With, or a file dropped on the Dock icon. macOS
// sends open-file, also before the app is ready; Windows and Linux start the
// app with the path as an argument. The page asks for them once it listens
// (app:readyForFiles) and opens them as File › Open would.
const MODEL_FILE = /\.(ffbm|orm2|json|orm)$/i
const pendingFiles = []
let filesReady = null

function openPath(p) {
  if (!MODEL_FILE.test(p) || !fs.existsSync(p)) return
  pendingFiles.push(p)
  flushFiles()
}

function flushFiles() {
  if (!filesReady || filesReady.isDestroyed()) return
  while (pendingFiles.length) {
    const p = pendingFiles.shift()
    try { filesReady.send('app:openPath', { path: p, content: fs.readFileSync(p, 'utf-8') }) }
    catch (err) { dialog.showErrorBox('Could not open the file', `${p}\n${err.message}`) }
  }
  if (mainWin && !mainWin.isDestroyed()) mainWin.focus()
}

ipcMain.on('app:readyForFiles', (event) => {
  if (!mainWin || event.sender !== mainWin.webContents) return
  filesReady = event.sender
  flushFiles()
})

app.on('open-file', (event, p) => {
  event.preventDefault()
  openPath(p)
  if (app.isReady() && (!mainWin || mainWin.isDestroyed())) createWindow()
})

for (const arg of process.argv.slice(1)) if (!arg.startsWith('-')) openPath(path.resolve(arg))

ipcMain.on('app:openGitHub', () => shell.openExternal('https://github.com/hidders/freefbm'))

// Unsaved changes: the page refuses to unload while the model is dirty
// (hooks/useDocumentState.js), and the question is asked here. Save asks the
// page to save; once it has, it calls window:closeNow and the close (or
// reload, or quit) goes ahead.
let quitting = false
app.on('before-quit', () => { quitting = true })

function guardUnsaved(win) {
  win.__pending = null   // 'reload' while a reload is waiting on the question
  win.webContents.on('did-finish-load', () => { win.__pending = null })
  win.webContents.on('will-prevent-unload', (event) => {
    const reload = win.__pending === 'reload'
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Save…', "Don't Save", 'Cancel'],
      defaultId: 0, cancelId: 2,
      message: 'Do you want to save the changes to this model?',
      detail: reload ? 'Your changes are lost if the window reloads without saving.'
                     : 'Your changes are lost if you close without saving.',
    })
    if (choice === 1) { event.preventDefault(); return }   // unload anyway
    // Save or Cancel: the window stays for now. After a save the page calls
    // window:closeNow, which finishes what was asked (close, quit or reload).
    win.__quitAfterSave = quitting
    quitting = false
    if (choice === 0) win.webContents.send('app:saveThenClose')
    else win.__pending = null
  })
}

ipcMain.on('window:closeNow', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win) return
  if (win.__pending === 'reload') { win.__pending = null; win.webContents.reload(); return }
  const quit = win.__quitAfterSave
  win.__quitAfterSave = false
  win.close()
  if (quit) app.quit()
})

ipcMain.on('window:document', (event, { path: filePath, dirty, title }) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  if (!win) return
  if (title) win.setTitle(title)
  if (process.platform === 'darwin') {
    win.setRepresentedFilename(filePath || '')
    win.setDocumentEdited(!!dirty)
  }
})

// The renderer says which Schema and Mapping menu items apply, and what the
// Mapping menu lists (src/utils/schemaActions.js, src/utils/mappingActions.js):
// { enabled: { id: bool }, mapping: { activeId, mappings: [{ id, label }], labels, checked } }.
// The menu is rebuilt when the Mapping menu's labels change, else only
// enabled flags are set.
let menuWin = null
let menuEnabled = {}
let mappingMenu = { activeId: null, mappings: [], labels: {}, checked: {} }
function applyMenuEnabled() {
  const menu = Menu.getApplicationMenu()
  for (const [id, on] of Object.entries(menuEnabled)) {
    const item = menu?.getMenuItemById(id)
    if (item) item.enabled = !!on
  }
}
ipcMain.on('window:menuState', (_event, state) => {
  menuEnabled = state?.enabled ?? {}
  const next = state?.mapping ?? mappingMenu
  if (JSON.stringify(next) !== JSON.stringify(mappingMenu)) {
    mappingMenu = next
    if (menuWin && !menuWin.isDestroyed()) buildMenu(menuWin)
  }
  applyMenuEnabled()
})

const EDIT_COMMANDS = new Set(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'])
ipcMain.on('window:nativeEdit', (event, cmd) => {
  if (EDIT_COMMANDS.has(cmd)) event.sender[cmd]()
})

// The verbalisation workbench: a second window of the same app (#workbench),
// which gets the model from the main window through workbench:msg.
let workbench = null
function openWorkbench() {
  if (workbench && !workbench.isDestroyed()) { workbench.focus(); return }
  workbench = new BrowserWindow({
    width: 1280, height: 820, minWidth: 800, minHeight: 500,
    title: 'Verbalisation workbench — FreeFBM',
    backgroundColor: '#f5f0e8',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  if (isDev) workbench.loadURL('http://localhost:5173/#workbench')
  else workbench.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'), { hash: 'workbench' })
  workbench.on('closed', () => { workbench = null })
}

ipcMain.handle('workbench:open', () => { openWorkbench() })

// Relays messages between the main window and the workbench.
ipcMain.on('workbench:msg', (event, msg) => {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w.webContents !== event.sender && !w.isDestroyed()) w.webContents.send('workbench:msg', msg)
  }
})

function buildMenu(win) {
  const isMac = process.platform === 'darwin'
  const send = (ch) => () => win.webContents.send(ch)
  const schemaAction = (id) => () => win.webContents.send('menu:schema', id)
  const mappingAction = (id, arg) => () => win.webContents.send('menu:mapping', id, arg)
  menuWin = win
  const mm = mappingMenu
  const mItem = (id, label, extra = {}) => ({ id, label: mm.labels?.[id] ?? label, click: mappingAction(id), ...extra })
  const template = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { label: 'About FreeFBM', click: send('menu:about') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New model', accelerator: 'CmdOrCtrl+N',       click: send('menu:new') },
        { label: 'Open…',     accelerator: 'CmdOrCtrl+O',       click: send('menu:open') },
        { type: 'separator' },
        { label: 'Save',      accelerator: 'CmdOrCtrl+S',       click: send('menu:save') },
        { label: 'Save as…',  accelerator: 'CmdOrCtrl+Shift+S', click: send('menu:saveAs') },
        { type: 'separator' },
        { label: 'Import schema', submenu: [
          { label: 'NORMA .orm…', click: send('menu:importNorma') },
          { label: 'OWL ontology and SHACL shapes…', click: send('menu:importRdf') },
          { label: 'OWL ontology into this file…', click: send('menu:importRdfInto') },
          { label: 'SQL DDL (PostgreSQL, Oracle, SQL Server, MySQL or SQLite)…', click: send('menu:importSql') },
        ] },
        { label: 'Export schema', submenu: [
          { label: 'NORMA .orm…', click: send('menu:exportNorma') },
          { label: 'OWL ontology and SHACL shapes…', click: send('menu:exportOwl') },
          { label: 'SQL DDL…', click: send('menu:exportSql') },
          { type: 'separator' },
          { label: 'Diagram as PDF…', accelerator: 'CmdOrCtrl+Shift+E', click: send('menu:exportPdf') },
        ] },
        { type: 'separator' },
        { label: 'Import data', submenu: [
          { label: 'Sample rows from SQL…', click: send('menu:loadSampleSql') },
        ] },
        { label: 'Export data', submenu: [
          { label: 'Sample rows as SQL…', click: send('menu:exportRowsSql') },
        ] },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      // The model's own undo, clipboard and selection; in a text field the
      // page passes them on as text editing (window:nativeEdit). The page
      // handles these keys itself, so the accelerators are only shown on
      // Windows and Linux (on macOS a key the page handled never reaches the menu).
      submenu: [
        { label: 'Undo',       accelerator: 'CmdOrCtrl+Z',       registerAccelerator: false, click: send('menu:undo') },
        { label: 'Redo',       accelerator: isMac ? 'Cmd+Shift+Z' : 'Ctrl+Y', registerAccelerator: false, click: send('menu:redo') },
        { type: 'separator' },
        { label: 'Cut',        accelerator: 'CmdOrCtrl+X',       registerAccelerator: false, click: send('menu:cut') },
        { label: 'Copy',       accelerator: 'CmdOrCtrl+C',       registerAccelerator: false, click: send('menu:copy') },
        { label: 'Paste',      accelerator: 'CmdOrCtrl+V',       registerAccelerator: false, click: send('menu:paste') },
        { label: 'Select all', accelerator: 'CmdOrCtrl+A',       registerAccelerator: false, click: send('menu:selectAll') },
        { type: 'separator' },
        // No accelerator on macOS: Backspace must keep deleting text in fields.
        { label: 'Remove from diagram', ...(isMac ? {} : { accelerator: 'Delete', registerAccelerator: false }), click: send('menu:removeFromDiagram') },
        { label: 'Delete from schema…', click: send('menu:deleteFromSchema') },
      ],
    },
    {
      label: 'View',
      submenu: [
        // Reloading drops the model; only offered while developing, and the
        // unsaved-changes question still applies.
        ...(isDev ? [{ label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => { win.__pending = 'reload'; win.webContents.reload() } }, { type: 'separator' }] : []),
        { label: 'Zoom in',    accelerator: 'CmdOrCtrl+=', click: send('menu:zoomIn') },
        { label: 'Zoom out',   accelerator: 'CmdOrCtrl+-', click: send('menu:zoomOut') },
        { label: 'Reset zoom', accelerator: 'CmdOrCtrl+0', click: send('menu:zoomReset') },
        { type: 'separator' },
        // The sidebar's tabs; the page handles the keys (Sidebar.jsx).
        { label: 'Browser',  accelerator: 'CmdOrCtrl+1', registerAccelerator: false, click: send('menu:sidebarBrowser') },
        { label: 'Problems', accelerator: 'CmdOrCtrl+2', registerAccelerator: false, click: send('menu:sidebarProblems') },
        { type: 'separator' },
        { label: 'Verbalisation workbench', accelerator: 'CmdOrCtrl+Shift+B', click: openWorkbench },
        { type: 'separator' },
        { role: 'toggleDevTools' }, { role: 'togglefullscreen' },
      ],
    },
    {
      // Acts on the active schema (src/utils/schemaActions.js).
      label: 'Schema',
      submenu: [
        { id: 'schema:newOrm2',        label: 'New ORM2 schema',        click: schemaAction('schema:newOrm2') },
        { id: 'schema:newRelational',  label: 'New relational schema',  click: schemaAction('schema:newRelational') },
        { type: 'separator' },
        { id: 'schema:generateTables', label: 'Generate tables…',       click: schemaAction('schema:generateTables') },
        { id: 'schema:generateOntology', label: 'Generate ontology',    click: schemaAction('schema:generateOntology') },
        { id: 'schema:checkAlignments', label: 'Check alignments',     click: schemaAction('schema:checkAlignments') },
        { id: 'schema:guessOrm',       label: 'Guess ORM2 schema…',     click: schemaAction('schema:guessOrm') },
        { id: 'schema:deriveOrm',      label: 'Derive ORM2 schema…',    click: schemaAction('schema:deriveOrm') },
        { id: 'schema:transform',      label: 'Transform…',             click: schemaAction('schema:transform') },
        { id: 'schema:refactor',       label: 'Refactor derived elements…', click: schemaAction('schema:refactor') },
        { id: 'schema:derivedTable',   label: 'Add derived table',      click: schemaAction('schema:derivedTable') },
        { type: 'separator' },
        { id: 'schema:namespaces',     label: 'Namespaces…',            click: schemaAction('schema:namespaces') },
        { type: 'separator' },
        { id: 'schema:delete',         label: 'Delete schema…',         click: schemaAction('schema:delete') },
      ],
    },
    {
      // Acts on the active mapping (src/utils/mappingActions.js).
      label: 'Mapping',
      submenu: [
        { label: 'Choose mapping', enabled: mm.mappings.length > 0, submenu: mm.mappings.length
          ? mm.mappings.map(x => ({ label: x.label, type: 'radio', checked: x.id === mm.activeId, click: mappingAction('mapping:choose', x.id) }))
          : [{ label: 'No mappings yet', enabled: false }] },
        { type: 'separator' },
        mItem('mapping:diagram', 'Show mapping diagram'),
        mItem('mapping:suggest', 'Suggest diagrams…'),
        mItem('mapping:addRule', 'Add rule'),
        { type: 'separator' },
        mItem('mapping:runForward', 'Run forward'),
        mItem('mapping:runBackward', 'Run backward'),
        mItem('mapping:roundTrip', 'Round trip'),
        { type: 'separator' },
        mItem('mapping:equivalence', 'Check equivalence'),
        mItem('mapping:accounting', 'Account for constraints'),
        { type: 'separator' },
        mItem('mapping:fold', 'Fold…'),
        mItem('mapping:lock', 'Constraints only', { type: 'checkbox', checked: !!mm.checked?.['mapping:lock'] }),
        { type: 'separator' },
        mItem('mapping:showTab', 'Show mappings tab'),
        mItem('mapping:delete', 'Delete mapping…'),
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Keyboard shortcuts', accelerator: 'CmdOrCtrl+/', click: send('menu:shortcuts') },
        { type: 'separator' },
        { label: 'FreeFBM on GitHub', click: () => shell.openExternal('https://github.com/hidders/freefbm') },
        ...(isMac ? [] : [{ type: 'separator' }, { label: 'About FreeFBM', click: send('menu:about') }]),
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  applyMenuEnabled()
}

ipcMain.handle('dialog:exportPdf', async (event, htmlContent) => {
  const win = BrowserWindow.fromWebContents(event.sender)
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: 'diagram.pdf',
    filters: [{ name: 'PDF Document', extensions: ['pdf'] }],
  })
  if (canceled || !filePath) return false

  // Render the self-contained SVG HTML in a hidden window and print to PDF
  const pdfWin = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true },
  })
  await pdfWin.loadURL(
    'data:text/html;charset=utf-8,' + encodeURIComponent(htmlContent)
  )
  const pdfBuffer = await pdfWin.webContents.printToPDF({
    printBackground: false,
    pageSize: 'A4',
    landscape: true,
  })
  pdfWin.close()
  fs.writeFileSync(filePath, pdfBuffer)
  return true
})

ipcMain.handle('dialog:openFile', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    // .orm2 and .json are the legacy extensions; they still open.
    // .orm is a NORMA model: File › Import schema › NORMA .orm… is its own entry, but
    // Open still imports one (as a new unsaved model) when it is picked.
    filters: [
      { name: 'FreeFBM Model', extensions: ['ffbm', 'orm2', 'json'] },
      { name: 'FreeFBM or NORMA Model', extensions: ['ffbm', 'orm2', 'json', 'orm'] },
    ],
    properties: ['openFile'],
  })
  if (canceled || !filePaths.length) return null
  return { path: filePaths[0], content: fs.readFileSync(filePaths[0], 'utf-8') }
})

ipcMain.handle('dialog:saveFile', async (event, { path: knownPath, defaultPath, content }) => {
  // Save to the file the model came from: no question.
  if (knownPath && /\.ffbm$/i.test(knownPath)) {
    fs.writeFileSync(knownPath, content, 'utf-8')
    return knownPath
  }
  const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    // Offer .ffbm even when the model was opened from a legacy .orm2/.json file
    defaultPath: (defaultPath || 'model.ffbm').replace(/\.(orm2|json|orm|ttl)$/i, '.ffbm'),
    filters: [{ name: 'FreeFBM Model', extensions: ['ffbm'] }],
  })
  if (canceled || !filePath) return null
  fs.writeFileSync(filePath, content, 'utf-8')
  return filePath
})

// File › Import schema › NORMA .orm…: a NORMA model, imported as a new unsaved model.
ipcMain.handle('dialog:openOrm', async (event) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    filters: [{ name: 'NORMA Model', extensions: ['orm'] }],
    properties: ['openFile'],
  })
  if (canceled || !filePaths.length) return null
  return { path: filePaths[0], content: fs.readFileSync(filePaths[0], 'utf-8') }
})

// NORMA .orm files written from an ORM2 schema (src/export/norma.js).
ipcMain.handle('dialog:saveOrm', async (event, { defaultPath, content }) => {
  const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    defaultPath: defaultPath || 'model.orm', filters: [{ name: 'NORMA Model', extensions: ['orm'] }],
  })
  if (canceled || !filePath) return null
  fs.writeFileSync(filePath, content, 'utf-8')
  return filePath
})

// File › Import schema › OWL ontology and SHACL shapes…: an ontology in Turtle or
// RDF/XML (any of <name>.ttl/.owl/.rdf/.xml, <name>.shacl.* or <name>.data.*
// may be picked), with its shapes and data graph beside it when they are there
// (src/import/owl.js).
ipcMain.handle('dialog:openOwl', async (event) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    filters: [
      { name: 'OWL ontology or SHACL shapes (Turtle, RDF/XML)', extensions: ['ttl', 'owl', 'rdf', 'xml'] },
      { name: 'Turtle', extensions: ['ttl'] }, { name: 'RDF/XML', extensions: ['owl', 'rdf', 'xml'] },
    ],
    properties: ['openFile'],
  })
  if (canceled || !filePaths.length) return null
  // <name>.ttl (or .owl, .rdf, .xml) is the ontology, <name>.shacl.* its
  // shapes and <name>.data.* its data graph, in either syntax
  const picked = filePaths[0]
  const ext = /\.(ttl|owl|rdf|xml)$/i
  const stem = picked.replace(/(\.shacl|\.data)?\.(ttl|owl|rdf|xml)$/i, '')
  const read = (p) => p && fs.existsSync(p) ? fs.readFileSync(p, 'utf-8') : null
  const first = (suffix) => ['ttl', 'owl', 'rdf', 'xml'].map(x => `${stem}${suffix}.${x}`).find(p => fs.existsSync(p)) ?? null
  const ontology = /\.(shacl|data)\.\w+$/i.test(picked) ? first('') : picked
  const shapesPath = first('.shacl'), dataPath = first('.data')
  // a shapes graph on its own (a plain SHACL file) is read as it is
  if (!ontology || !ext.test(ontology)) return { path: picked, content: read(picked), shapes: null, data: /\.data\.\w+$/i.test(picked) ? null : read(dataPath) }
  return { path: ontology, content: read(ontology), shapes: shapesPath === ontology ? null : read(shapesPath), data: read(dataPath) }
})

// OWL 2 ontologies in Turtle written from an ORM2 schema (src/export/owl.js).
// The OWL ontology, and its SHACL shapes beside it as <name>.shacl.ttl.
ipcMain.handle('dialog:saveOwl', async (event, { defaultPath, content, shapes, data, derive }) => {
  const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    defaultPath: defaultPath || 'model.ttl', filters: [{ name: 'Turtle (OWL 2 ontology)', extensions: ['ttl'] }],
  })
  if (canceled || !filePath) return null
  fs.writeFileSync(filePath, content, 'utf-8')
  let shapesPath = null
  if (shapes != null) {
    shapesPath = filePath.replace(/(\.shacl)?\.ttl$/i, '') + '.shacl.ttl'
    fs.writeFileSync(shapesPath, shapes, 'utf-8')
  }
  let dataPath = null
  if (data != null) {
    dataPath = filePath.replace(/(\.shacl|\.data)?\.ttl$/i, '') + '.data.ttl'
    fs.writeFileSync(dataPath, data, 'utf-8')
  }
  let derivePath = null
  if (derive != null) {
    derivePath = filePath.replace(/(\.shacl|\.data)?\.ttl$/i, '') + '.derive.rq'
    fs.writeFileSync(derivePath, derive, 'utf-8')
  }
  return { path: filePath, shapesPath, dataPath, derivePath }
})

// SQL scripts: DDL read into, or written from, a relational schema.
const SQL_FILTERS = [{ name: 'SQL Script', extensions: ['sql', 'ddl', 'pgsql'] }, { name: 'All Files', extensions: ['*'] }]

ipcMain.handle('dialog:openSql', async (event) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    filters: SQL_FILTERS, properties: ['openFile'],
  })
  if (canceled || !filePaths.length) return null
  return { path: filePaths[0], content: fs.readFileSync(filePaths[0], 'utf-8') }
})

ipcMain.handle('dialog:saveSql', async (event, { defaultPath, content }) => {
  const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    defaultPath: defaultPath || 'schema.sql', filters: SQL_FILTERS,
  })
  if (canceled || !filePath) return null
  fs.writeFileSync(filePath, content, 'utf-8')
  return filePath
})

// Rule files (.vr) for the workbench.
const RULE_FILTERS = [{ name: 'Verbalisation Rules', extensions: ['vr'] }, { name: 'All Files', extensions: ['*'] }]

ipcMain.handle('dialog:openRules', async (event) => {
  const { canceled, filePaths } = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
    filters: RULE_FILTERS, properties: ['openFile'],
  })
  if (canceled || !filePaths.length) return null
  return { path: filePaths[0], content: fs.readFileSync(filePaths[0], 'utf-8') }
})

ipcMain.handle('dialog:saveRules', async (event, { defaultPath, content }) => {
  const { canceled, filePath } = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender), {
    defaultPath: defaultPath || 'english.vr', filters: RULE_FILTERS,
  })
  if (canceled || !filePath) return null
  fs.writeFileSync(filePath, content, 'utf-8')
  return filePath
})

app.whenReady().then(() => {
  if (hasDevIcon && process.platform === 'darwin') app.dock?.setIcon(devIcon)
  createWindow()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
