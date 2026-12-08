import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, net, screen, shell, Tray } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { ClientLogWatcher, findClientTxt, LogEvent } from './clientLog';
import { ACTS, STEP_TYPES, activeGuide, activeGuideInfo, applyZoneEntered, campaignGroup, completeNext, isIgnoredArea, lookupZone, undoLast, validateGuide, AutoBatch, GuideState } from './guide';
import { GuideStore } from './guideStore';
import { Updater } from './updater';
import { Recorder, draftActsFromRecordings } from './recorder';
import { createCharacter, deleteCharacter, onLevelUp, onNamedInLog, onNewCharacterStart, renameCharacter, startWithoutCharacter, switchTo } from './characters';
import { importBuild, pickSetForProgress } from './builds';
import { buildTreePayload } from './tree';
import { APPEARANCE_PRESETS, SettingsStore, defaultSettings } from './store';
import type { Hotkeys, Settings } from './types';
import questRewards from '../data/quest-rewards.json';

const ROOT = path.join(__dirname, '..', '..');
const RENDERER = path.join(ROOT, 'renderer');
const PRELOAD = path.join(__dirname, 'preload.js');

if (!app.requestSingleInstanceLock()) app.quit();

// On some Windows PCs (often with NVIDIA cards) transparent windows draw a solid black
// background while GPU acceleration is on (electron/electron#40515), so background opacity
// does nothing. The overlay is just text and a few shapes, so software rendering is plenty.
app.disableHardwareAcceleration();

let store: SettingsStore;
let overlay: BrowserWindow | null = null;
let treeWin: BrowserWindow | null = null;
let settingsWin: BrowserWindow | null = null;
let noteWin: BrowserWindow | null = null;
let guideStore: GuideStore;
let updater: Updater | null = null;
let lastUpdateState = '';
let recorder: Recorder;
let tray: Tray | null = null;
let clickThrough = false;
let clientStatus = { ok: false, message: '还没开始' };
let hotkeyErrors: string[] = [];
const watcher = new ClientLogWatcher();

// ---------- state shared with the pages ----------

function activeBuild() {
  const s = store.get();
  return s.builds.find((b) => b.id === s.activeBuildId) || null;
}

function currentActNumber() {
  return ACTS[store.get().guide.currentAct]?.actNumber ?? 1;
}

function autoIndexes() {
  const build = activeBuild();
  const level = store.get().character.level;
  const act = currentActNumber();
  return {
    skillSet: build ? pickSetForProgress(build.skillSets.map((s) => s.title), act, level) : 0,
    treeSpec: build ? pickSetForProgress(build.treeSpecs.map((t) => t.title), act, level) : 0,
  };
}

function snapshot() {
  return {
    settings: store.get(),
    activeBuild: activeBuild(),
    auto: autoIndexes(),
    status: { clientTxt: clientStatus, clickThrough, hotkeyErrors },
    guide: activeGuideInfo(),
    update: updater?.status ?? null,
  };
}

let lastTreeKey = '';
function broadcast() {
  const snap = snapshot();
  for (const w of [overlay, treeWin, settingsWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('state', snap);
  }
  // Only redraw the tree when the build or chosen spec actually changes.
  const s = store.get();
  const treeKey = `${s.activeBuildId}|${s.pinnedTreeSpec ?? 'auto:' + snap.auto.treeSpec}`;
  if (treeKey !== lastTreeKey) {
    lastTreeKey = treeKey;
    if (treeWin && !treeWin.isDestroyed()) treeWin.webContents.send('tree:changed', null);
  }
}

// The last batch of steps a zone change ticked (kept in memory only; it is short-lived and
// belongs to the character that was active when it happened).
let lastAuto: (AutoBatch & { characterId: string | null }) | null = null;

function guideState(): GuideState {
  const g = store.get().guide;
  const mine = lastAuto && lastAuto.characterId === store.get().activeCharacterId ? lastAuto : null;
  return { currentAct: g.currentAct, completed: new Set(g.completed), lastAuto: mine };
}

function keepLastAuto(state: GuideState) {
  lastAuto = state.lastAuto ? { ...state.lastAuto, characterId: store.get().activeCharacterId } : null;
}

function saveGuide(state: GuideState) {
  keepLastAuto(state);
  store.update((s) => {
    s.guide.currentAct = Math.max(0, Math.min(state.currentAct, ACTS.length - 1));
    s.guide.completed = [...state.completed];
  });
}

// ---------- Client.txt ----------

function onLogEvent(event: LogEvent) {
  if (store.get().guide.record) recorder.record(event);
  if (event.kind === 'level') {
    // May switch to another character's progress (see characters.ts for the rules).
    store.update((s) => { onLevelUp(s, event.name, event.className, event.level); });
    broadcast();
    return;
  }
  if (event.kind === 'death') {
    let switched = false;
    store.update((s) => { switched = onNamedInLog(s, event.name); });
    if (switched) afterGuideChanged();
    return;
  }
  if (event.kind !== 'zone' || isIgnoredArea(event.areaCode)) return;
  // A brand new character always starts in The Riverbank (area level 1).
  if (event.areaCode.toLowerCase() === 'g1_1' && event.areaLevel === 1) {
    let created = false;
    store.update((s) => { created = onNewCharacterStart(s); });
    if (created) afterGuideChanged();
  }
  // Unknown campaign zones (new acts) still count: they show by code until you name them.
  const group = campaignGroup(event.areaCode);
  const zone = lookupZone(event.areaCode)
    ?? (group ? { id: event.areaCode.toLowerCase(), name: `New zone ${event.areaCode}`, act: 0 } : null);
  if (!zone) return; // maps, endgame areas, anything that isn't campaign
  const fromZone = store.get().lastZone?.id ?? null;
  store.update((s) => { s.lastZone = zone; });
  // No character loaded yet: show the zone, but don't move anyone's guide.
  if (store.get().activeCharacterId && store.get().guide.autoAdvance) {
    const state = guideState();
    if (applyZoneEntered(state, zone.id, store.get().guide.catchUp, fromZone)) saveGuide(state);
    else keepLastAuto(state);
  }
  broadcast();
}

/** After the guide changes, keep the current act in range and forget ticks for steps that no longer exist. */
function afterGuideChanged() {
  const ids = new Set(ACTS.flatMap((a) => a.steps.map((st) => st.id)));
  store.update((s) => {
    s.guide.currentAct = Math.max(0, Math.min(s.guide.currentAct, ACTS.length - 1));
    s.guide.completed = s.guide.completed.filter((id) => ids.has(id));
  });
  broadcast();
}

async function startWatcher(autoDetect: boolean) {
  let p = store.get().clientTxtPath;
  if (!p && autoDetect) {
    p = (await findClientTxt()) || '';
    if (p) store.update((s) => { s.clientTxtPath = p; });
  }
  if (p) watcher.start(p);
  else clientStatus = { ok: false, message: '没找到 Client.txt。先打开游戏，或者在设置里选择这个文件。' };
  broadcast();
}

watcher.on('event', onLogEvent);
watcher.on('status', (st) => { clientStatus = st; broadcast(); });

// ---------- windows ----------

const webPreferences = { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true };

function keepOnTop(win: BrowserWindow) {
  win.setAlwaysOnTop(true, 'screen-saver'); // sits above borderless-fullscreen games
  win.setVisibleOnAllWorkspaces(true);
}

function createOverlay() {
  const s = store.get();
  const area = screen.getPrimaryDisplay().workArea;
  const b = s.overlayBounds || { width: 380, height: 560, x: area.x + area.width - 400, y: area.y + 80 };
  overlay = new BrowserWindow({
    ...b, minWidth: 220, minHeight: 160,
    frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, hasShadow: false,
    skipTaskbar: true, focusable: false, // never steals keyboard focus from the game
    alwaysOnTop: true, show: false, webPreferences,
  });
  keepOnTop(overlay);
  overlay.loadFile(path.join(RENDERER, 'overlay.html'));
  overlay.once('ready-to-show', () => overlay?.showInactive());
  const saveBounds = () => { if (overlay && !overlay.isDestroyed()) store.update((st) => { st.overlayBounds = overlay!.getBounds(); }); };
  overlay.on('moved', saveBounds);
  overlay.on('resized', saveBounds);
  overlay.on('closed', () => { overlay = null; });
}

function toggleTree() {
  if (treeWin && !treeWin.isDestroyed()) {
    if (treeWin.isVisible()) treeWin.hide(); else treeWin.showInactive();
    return;
  }
  const s = store.get();
  const area = screen.getPrimaryDisplay().workArea;
  const b = s.treeBounds || { width: 620, height: 620, x: area.x + 60, y: area.y + 80 };
  treeWin = new BrowserWindow({
    ...b, minWidth: 300, minHeight: 300,
    frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, hasShadow: false,
    skipTaskbar: true, focusable: false, alwaysOnTop: true, show: false, webPreferences,
  });
  keepOnTop(treeWin);
  treeWin.loadFile(path.join(RENDERER, 'tree.html'));
  treeWin.once('ready-to-show', () => treeWin?.showInactive());
  const saveBounds = () => { if (treeWin && !treeWin.isDestroyed()) store.update((st) => { st.treeBounds = treeWin!.getBounds(); }); };
  treeWin.on('moved', saveBounds);
  treeWin.on('resized', saveBounds);
  treeWin.on('closed', () => { treeWin = null; });
}

function openSettings(tab?: string) {
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.show(); settingsWin.focus();
    if (tab) settingsWin.webContents.executeJavaScript(`window.showTab && window.showTab(${JSON.stringify(tab)})`).catch(() => {});
    return;
  }
  settingsWin = new BrowserWindow({
    width: 760, height: 720, minWidth: 600, minHeight: 500,
    title: 'PoE2 升级提醒：设置', autoHideMenuBar: true,
    backgroundColor: '#17171c', webPreferences,
  });
  settingsWin.loadFile(path.join(RENDERER, 'settings.html'), tab ? { hash: tab } : undefined);
  settingsWin.on('closed', () => { settingsWin = null; });
}

function openNoteWindow() {
  if (!store.get().guide.record) return; // notes only make sense while recording
  if (noteWin && !noteWin.isDestroyed()) { noteWin.show(); noteWin.focus(); return; }
  const area = screen.getPrimaryDisplay().workArea;
  noteWin = new BrowserWindow({
    width: 460, height: 120, x: Math.round(area.x + area.width / 2 - 230), y: area.y + 120,
    frame: false, transparent: true, resizable: false, skipTaskbar: true, alwaysOnTop: true, show: false, webPreferences,
  });
  keepOnTop(noteWin);
  noteWin.loadFile(path.join(RENDERER, 'note.html'));
  noteWin.once('ready-to-show', () => { noteWin?.show(); noteWin?.focus(); });
  noteWin.on('blur', () => noteWin?.close()); // clicking back into the game cancels
  noteWin.on('closed', () => { noteWin = null; });
}

function toggleOverlay() {
  if (!overlay) return createOverlay();
  if (overlay.isVisible()) overlay.hide(); else overlay.showInactive();
}

function setClickThrough(on: boolean) {
  clickThrough = on;
  for (const w of [overlay, treeWin]) if (w && !w.isDestroyed()) w.setIgnoreMouseEvents(on, { forward: true });
  broadcast();
}

/** Resize a frameless overlay window from code (Apply button or corner grip), and save the
 *  result ourselves: 'resized' only fires for OS-driven resizes. The window stays
 *  non-resizable: making a transparent window resizable, even briefly, can break its
 *  transparency on Windows (solid background whatever the opacity setting). */
const MIN_SIZE = { overlayBounds: [220, 160], treeBounds: [300, 300] } as const;

function setWindowSize(win: BrowserWindow | null, width: number, height: number, key: 'overlayBounds' | 'treeBounds') {
  if (!win || win.isDestroyed()) return null;
  if (!Number.isFinite(width) || !Number.isFinite(height)) return win.getBounds();
  // A non-resizable window on Windows can report (and enforce) its starting size as its
  // minimum, which blocked shrinking. Set the real limits explicitly before resizing.
  const [minW, minH] = MIN_SIZE[key];
  win.setMinimumSize(minW, minH);
  win.setMaximumSize(10000, 10000);
  const b = win.getBounds();
  win.setBounds({ x: b.x, y: b.y, width: Math.max(minW, Math.round(width)), height: Math.max(minH, Math.round(height)) });
  const nb = win.getBounds();
  store.update((st) => { st[key] = nb; });
  return { width: nb.width, height: nb.height };
}

// ---------- hotkeys ----------

function registerHotkeys(keys: Hotkeys) {
  globalShortcut.unregisterAll();
  hotkeyErrors = [];
  const actions: Record<keyof Hotkeys, () => void> = {
    toggleOverlay,
    clickThrough: () => setClickThrough(!clickThrough),
    nextStep: () => { const st = guideState(); if (completeNext(st)) { saveGuide(st); broadcast(); } },
    prevStep: () => { const st = guideState(); if (undoLast(st)) { saveGuide(st); broadcast(); } },
    toggleTree,
    openSettings: () => openSettings(),
    addNote: openNoteWindow,
  };
  for (const [name, accel] of Object.entries(keys) as [keyof Hotkeys, string][]) {
    if (!accel) continue;
    try {
      if (!globalShortcut.register(accel, actions[name])) hotkeyErrors.push(`${accel} is already used by another program`);
    } catch {
      hotkeyErrors.push(`"${accel}" is not a valid shortcut`);
    }
  }
}

// ---------- tray ----------

function createTray() {
  const icon = nativeImage.createFromPath(path.join(RENDERER, 'icon.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip('PoE2 升级提醒（单击显示 / 隐藏）');
  rebuildTrayMenu();
  tray.on('click', toggleOverlay);
}

function rebuildTrayMenu() {
  if (!tray) return;
  const ready = updater?.status.state === 'ready';
  tray.setContextMenu(Menu.buildFromTemplate([
    ...(ready ? [{ label: `重启并更新（v${updater!.status.version}）`, click: () => updater?.install() }, { type: 'separator' as const }] : []),
    { label: '显示 / 隐藏提醒框', click: toggleOverlay },
    { label: '显示 / 隐藏天赋树', click: toggleTree },
    { label: '设置', click: () => openSettings() },
    { label: '重置窗口位置', click: () => {
      store.update((s) => { s.overlayBounds = null; s.treeBounds = null; });
      overlay?.close(); treeWin?.close(); setTimeout(createOverlay, 100);
    } },
    { label: '检查更新', click: () => updater?.check() },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
  ]));
}

// ---------- IPC ----------

const PATCHABLE_SECTIONS = ['appearance', 'guide', 'hotkeys', 'character'] as const;
const PATCHABLE_FIELDS = ['pinnedSkillSet', 'pinnedTreeSpec', 'overlayTab', 'clientTxtPath'] as const;

function registerIpc() {
  ipcMain.handle('state:get', () => snapshot());
  ipcMain.handle('update:check', () => updater?.check());
  ipcMain.handle('update:install', () => updater?.install());
  ipcMain.handle('static:get', () => ({
    acts: ACTS, stepTypes: STEP_TYPES, quests: questRewards, presets: APPEARANCE_PRESETS,
  }));

  // Generic, validated settings update: only known sections and keys of the right type.
  ipcMain.handle('settings:patch', (_e, patch: Record<string, any>) => {
    const defaults = defaultSettings();
    let hotkeysChanged = false;
    let clientChanged = false;
    store.update((s) => {
      for (const section of PATCHABLE_SECTIONS) {
        const values = patch?.[section];
        if (!values || typeof values !== 'object') continue;
        for (const [k, v] of Object.entries(values)) {
          const def = (defaults[section] as any)[k];
          if (def === undefined || typeof def !== typeof v) continue;
          (s[section] as any)[k] = v;
          if (section === 'hotkeys') hotkeysChanged = true;
        }
        if (section === 'appearance') s.appearance.preset = values.preset ?? 'Custom';
      }
      for (const field of PATCHABLE_FIELDS) {
        if (!(field in (patch || {}))) continue;
        const v = patch[field];
        if (field === 'clientTxtPath' && typeof v === 'string') { s.clientTxtPath = v; clientChanged = true; }
        if ((field === 'pinnedSkillSet' || field === 'pinnedTreeSpec') && (v === null || Number.isInteger(v))) (s as any)[field] = v;
        if (field === 'overlayTab' && ['guide', 'gems', 'notes', 'rewards'].includes(v)) s.overlayTab = v;
      }
    });
    if (hotkeysChanged) registerHotkeys(store.get().hotkeys);
    if (clientChanged) startWatcher(false);
    broadcast();
    return snapshot();
  });

  ipcMain.handle('appearance:preset', (_e, name: string) => {
    const preset = APPEARANCE_PRESETS[name];
    if (preset) { store.update((s) => { s.appearance = { preset: name, ...preset }; }); broadcast(); }
  });

  const guideAction = (fn: (st: GuideState) => boolean) => { const st = guideState(); if (fn(st)) { saveGuide(st); broadcast(); } };
  // Manual edits become the last change, so a later undo or walk-back must not replay an older batch.
  const manualAction = (fn: (st: GuideState) => boolean) => guideAction((st) => { st.lastAuto = null; return fn(st); });
  ipcMain.handle('guide:toggleStep', (_e, id: string) => manualAction((st) => {
    if (st.completed.has(id)) st.completed.delete(id); else st.completed.add(id);
    return true;
  }));
  ipcMain.handle('guide:setAct', (_e, index: number) => manualAction((st) => {
    if (!Number.isInteger(index) || index < 0 || index >= ACTS.length) return false;
    st.currentAct = index; return true;
  }));
  ipcMain.handle('guide:next', () => guideAction(completeNext));
  ipcMain.handle('guide:prev', () => guideAction(undoLast));
  ipcMain.handle('guide:resetAct', () => manualAction((st) => {
    for (const step of ACTS[st.currentAct].steps) st.completed.delete(step.id);
    return true;
  }));
  ipcMain.handle('guide:resetAll', () => manualAction((st) => { st.completed.clear(); st.currentAct = 0; return true; }));

  ipcMain.handle('build:import', async (_e, input: string) => {
    if (typeof input !== 'string' || !input.trim()) return { ok: false, error: '先粘贴 PoB 代码或 build 攻略链接。' };
    try {
      const build = await importBuild(input);
      if (!build.skillSets.length && !build.treeSpecs.length && !build.notes.length) {
        return { ok: false, error: '读到了 build，但里面没有宝石、天赋树或笔记。' };
      }
      store.update((s) => {
        s.builds.unshift(build); s.activeBuildId = build.id;
        s.pinnedSkillSet = null; s.pinnedTreeSpec = null;
      });
      broadcast();
      return { ok: true, name: build.name };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });
  ipcMain.handle('build:activate', (_e, id: string) => {
    store.update((s) => { if (s.builds.some((b) => b.id === id)) { s.activeBuildId = id; s.pinnedSkillSet = null; s.pinnedTreeSpec = null; } });
    broadcast();
  });
  ipcMain.handle('build:delete', (_e, id: string) => {
    store.update((s) => {
      s.builds = s.builds.filter((b) => b.id !== id);
      if (s.activeBuildId === id) s.activeBuildId = s.builds[0]?.id ?? null;
    });
    broadcast();
  });
  ipcMain.handle('build:rename', (_e, id: string, name: string) => {
    if (typeof name !== 'string' || !name.trim()) return;
    store.update((s) => { const b = s.builds.find((x) => x.id === id); if (b) b.name = name.trim().slice(0, 80); });
    broadcast();
  });

  ipcMain.handle('quests:toggle', (_e, id: string) => {
    store.update((s) => {
      const set = new Set(s.questsChecked);
      if (set.has(id)) set.delete(id); else set.add(id);
      s.questsChecked = [...set];
    });
    broadcast();
  });
  ipcMain.handle('quests:reset', () => { store.update((s) => { s.questsChecked = []; }); broadcast(); });

  ipcMain.handle('client:detect', async () => {
    const p = await findClientTxt();
    if (p) { store.update((s) => { s.clientTxtPath = p; }); watcher.start(p); }
    broadcast();
    return p;
  });
  ipcMain.handle('client:browse', async () => {
    const res = await dialog.showOpenDialog(settingsWin ?? undefined as any, {
      title: '选择 Path of Exile 2 的 Client.txt（在游戏文件夹的 logs 里）',
      filters: [{ name: 'Client.txt', extensions: ['txt'] }],
      properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    const p = res.filePaths[0];
    store.update((s) => { s.clientTxtPath = p; });
    watcher.start(p);
    broadcast();
    return p;
  });

  ipcMain.handle('window:openSettings', (_e, tab?: string) => openSettings(tab));
  ipcMain.handle('window:toggleTree', () => toggleTree());
  ipcMain.handle('window:hideOverlay', () => overlay?.hide());
  ipcMain.handle('window:hideTree', () => treeWin?.hide());
  ipcMain.handle('window:clickThrough', (_e, on: boolean) => setClickThrough(!!on));
  ipcMain.handle('window:setOverlaySize', (_e, w: number, h: number) => setWindowSize(overlay, w, h, 'overlayBounds'));
  ipcMain.handle('window:setTreeSize', (_e, w: number, h: number) => setWindowSize(treeWin, w, h, 'treeBounds'));

  // ----- characters -----
  const charAction = (fn: (s: Settings) => void) => { store.update(fn); afterGuideChanged(); };
  ipcMain.handle('char:switch', (_e, id: string) => charAction((s) => { switchTo(s, id); }));
  ipcMain.handle('char:new', (_e, name?: string) => charAction((s) => { createCharacter(s, typeof name === 'string' ? name : ''); }));
  ipcMain.handle('char:rename', (_e, id: string, name: string) => {
    if (typeof name === 'string') charAction((s) => renameCharacter(s, id, name));
  });
  ipcMain.handle('char:delete', (_e, id: string) => charAction((s) => deleteCharacter(s, id)));

  // ----- guide sources -----
  const guideResult = (fn: () => Promise<string>) => async () => {
    try { const message = await fn(); afterGuideChanged(); return { ok: true, message }; }
    catch (err: any) { return { ok: false, error: err?.message || String(err) }; }
  };
  ipcMain.handle('guide:updateXile', guideResult(async () => {
    const next = await guideStore.downloadXileHud();
    const { keptDrafts } = guideStore.replaceKeepingMine(next);
    return `已从 ${next.source} 加载 ${next.acts.length} 章。${keptDrafts ? `保留了 ${keptDrafts} 个它还没覆盖的录制章节。` : ''}`;
  }));
  ipcMain.handle('guide:import', guideResult(async () => {
    const res = await dialog.showOpenDialog(settingsWin ?? undefined as any, {
      title: '导入路线文件', filters: [{ name: '路线文件（JSON）', extensions: ['json'] }], properties: ['openFile'],
    });
    if (res.canceled || !res.filePaths[0]) throw new Error('已取消。');
    const file = res.filePaths[0];
    if (fs.statSync(file).size > 20 * 1024 * 1024) throw new Error('这个文件太大了，不像是路线文件。');
    let raw: unknown;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error('这个文件不是有效的 JSON。'); }
    const next = validateGuide(raw, `导入：${path.basename(file)}`);
    const { keptDrafts } = guideStore.replaceKeepingMine(next);
    return `已导入 ${next.acts.length} 章。${keptDrafts ? `保留了 ${keptDrafts} 个录制章节。` : ''}`;
  }));
  ipcMain.handle('guide:export', guideResult(async () => {
    const res = await dialog.showSaveDialog(settingsWin ?? undefined as any, {
      title: '保存我的路线', defaultPath: 'poe2-leveling-guide.json', filters: [{ name: '路线文件（JSON）', extensions: ['json'] }],
    });
    if (res.canceled || !res.filePath) throw new Error('已取消。');
    const g = activeGuide();
    fs.writeFileSync(res.filePath, JSON.stringify({ source: g.source, acts: g.acts, zones: g.zones }, null, 2), 'utf8');
    return `已保存到 ${res.filePath}`;
  }));
  ipcMain.handle('guide:resetBuiltIn', guideResult(async () => { guideStore.reset(); return '已换回自带路线。'; }));
  ipcMain.handle('guide:addRecorded', guideResult(async () => {
    const sessions = recorder.list().map((r) => recorder.read(r.file));
    const nameFor = (code: string) => lookupZone(code)?.name ?? `New zone ${code}`;
    const g = activeGuide();
    const drafts = draftActsFromRecordings(sessions, g.acts, nameFor);
    if (!drafts.length) throw new Error('录制里没有新章节，录到的区域路线里都已经有了。');
    guideStore.save({ ...g, acts: [...g.acts, ...drafts], source: `${g.source.replace(/ \+ recorded acts$/, '')} + recorded acts`, updatedAt: Date.now() });
    return `已添加：${drafts.map((a) => a.actName).join('、')}。`;
  }));
  ipcMain.handle('zones:rename', (_e, code: string, name: string) => {
    if (typeof code !== 'string' || typeof name !== 'string' || !campaignGroup(code)) return;
    const group = campaignGroup(code)!;
    guideStore.renameZone(code, name, group.kind === 'act' ? group.n : 4 + group.n);
    afterGuideChanged();
  });

  // ----- recordings -----
  ipcMain.handle('rec:list', () => recorder.list().map((r) => ({
    ...r, unknownZones: r.unknownZones.map((code) => ({ code, name: lookupZone(code)?.name ?? '' })),
  })));
  ipcMain.handle('rec:openFolder', () => shell.openPath(recorder.folder()));
  ipcMain.handle('rec:delete', (_e, file: string) => { if (typeof file === 'string') recorder.delete(file); });
  ipcMain.handle('rec:newSession', () => recorder.newSession());
  ipcMain.handle('note:save', (_e, text: string) => {
    if (typeof text === 'string') recorder.note(text);
    noteWin?.close();
  });
  ipcMain.handle('note:close', () => noteWin?.close());

  ipcMain.handle('tree:get', () => {
    const build = activeBuild();
    if (!build) return null;
    const s = store.get();
    return buildTreePayload(build, s.pinnedTreeSpec ?? autoIndexes().treeSpec);
  });
}

// ---------- lifecycle ----------

app.on('second-instance', () => openSettings());

app.whenReady().then(async () => {
  store = new SettingsStore(path.join(app.getPath('userData'), 'settings.json'));
  guideStore = new GuideStore(path.join(app.getPath('userData'), 'guide.json'), (url, init) => net.fetch(url, init));
  store.update(startWithoutCharacter);
  guideStore.load();
  afterGuideChanged();
  recorder = new Recorder(path.join(app.getPath('userData'), 'recordings'));
  registerIpc();
  registerHotkeys(store.get().hotkeys);
  createTray();
  updater = new Updater(() => {
    // Rebuild the tray menu only when the state changes (not on every download tick).
    if (updater!.status.state !== lastUpdateState) { lastUpdateState = updater!.status.state; rebuildTrayMenu(); }
    broadcast();
  });
  updater.start();
  createOverlay();
  await startWatcher(true);
  if (!store.get().clientTxtPath) openSettings('general'); // first run help
});

app.on('window-all-closed', () => { /* keep running in the tray */ });
app.on('will-quit', () => { globalShortcut.unregisterAll(); watcher.stop(); store?.flush(); });

export type { Settings };
