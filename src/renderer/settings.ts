// Settings window.

let stStatic: StaticData;
let stSnap: Snapshot;
let stPatchTimer: number | undefined;
let stPendingAppearance: Partial<Appearance> = {};

const ST_FONTS = ['Segoe UI', 'Verdana', 'Tahoma', 'Arial', 'Calibri', 'Trebuchet MS', 'Georgia', 'Consolas', 'Bahnschrift'];
const ST_RANGES: (keyof Appearance)[] = ['fontSize', 'lineHeight', 'bgOpacity', 'windowOpacity', 'cornerRadius'];
const ST_COLORS: (keyof Appearance)[] = ['textColor', 'mutedColor', 'accentColor', 'currentColor', 'bgColor'];
const ST_CHECKS: (keyof Appearance)[] = ['textOutline', 'boldText', 'compact', 'typeRingColors'];
const ST_PRESET_NAMES: Record<string, string> = { Default: '默认', 'High contrast': '高对比度', Minimal: '极简', 'Large print': '大字' };
const ST_GUIDE_CHECKS = ['autoAdvance', 'catchUp', 'showHints', 'showOptional', 'showCompleted', 'record'];
const ST_HOTKEY_LABELS: Record<string, string> = {
  toggleOverlay: '显示 / 隐藏提醒框',
  clickThrough: '鼠标穿透 开 / 关',
  nextStep: '勾掉当前这一步',
  prevStep: '撤销上一次勾选',
  toggleTree: '显示 / 隐藏天赋树',
  openSettings: '打开设置',
  addNote: '添加笔记（录制时）',
};

function showTab(name: string) {
  document.querySelectorAll<HTMLElement>('main > section').forEach((s) => s.classList.toggle('hidden', s.id !== `tab-${name}`));
  document.querySelectorAll<HTMLButtonElement>('.side button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
}
(window as any).showTab = showTab;

function patch(values: Record<string, unknown>) {
  return api.invoke('settings:patch', values);
}

/** Sliders fire many events: send appearance changes at most every 60 ms. */
/** Fills a range slider's track up to its value (see input[type=range] in settings.css). */
function stPaintRange(el: HTMLInputElement) {
  const min = parseFloat(el.min || '0'), max = parseFloat(el.max || '100');
  const pct = max > min ? ((parseFloat(el.value) - min) / (max - min)) * 100 : 0;
  el.style.setProperty('--pct', `${Math.max(0, Math.min(100, pct))}%`);
}
document.addEventListener('input', (e) => {
  const t = e.target as HTMLInputElement;
  if (t && t.type === 'range') stPaintRange(t);
});

function patchAppearance(values: Partial<Appearance>) {
  Object.assign(stPendingAppearance, values);
  applyAppearance({ ...stSnap.settings.appearance, ...stPendingAppearance }, $('#preview'));
  window.clearTimeout(stPatchTimer);
  stPatchTimer = window.setTimeout(() => {
    const send = stPendingAppearance; stPendingAppearance = {};
    patch({ appearance: send });
  }, 60);
}

async function stInit() {
  stStatic = await api.invoke<StaticData>('static:get');
  stSnap = await api.invoke<Snapshot>('state:get');
  api.on('state', async (snap: Snapshot) => {
    const guideChanged = snap.guide.version !== stSnap.guide.version;
    stSnap = snap;
    if (guideChanged) { stStatic = await api.invoke<StaticData>('static:get'); stFillActs(); stLoadRecordings(); }
    stRender();
  });

  document.querySelectorAll<HTMLButtonElement>('.side button').forEach((b) => { b.onclick = () => showTab(b.dataset.tab!); });
  showTab(location.hash.replace('#', '') || 'general');

  // General
  $('#clientDetect').onclick = async () => {
    const p = await api.invoke<string | null>('client:detect');
    if (!p) alert('没能自动找到 Client.txt。先打开 Path of Exile 2 再试一次，或者点「手动选择…」。');
  };
  $('#clientBrowse').onclick = () => api.invoke('client:browse');
  ($('#charLevel') as HTMLInputElement).onchange = (e) => {
    const lvl = Math.max(1, Math.min(100, parseInt((e.target as HTMLInputElement).value, 10) || 1));
    patch({ character: { level: lvl } });
  };

  // Characters
  $('#charNew').onclick = () => api.invoke('char:new');
  $('#charList').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-cact]');
    if (!b) return;
    const id = b.dataset.id!;
    if (b.dataset.cact === 'switch') api.invoke('char:switch', id);
    if (b.dataset.cact === 'delete' && confirm('删除这个角色和它的进度？')) api.invoke('char:delete', id);
    if (b.dataset.cact === 'rename') {
      // Electron has no prompt(), so edit the name in place.
      const nameEl = b.closest('.build')!.querySelector('.name') as HTMLElement;
      const current = id === stSnap.settings.activeCharacterId ? stSnap.settings.character.name : stSnap.settings.characters.find((c) => c.id === id)?.name || '';
      nameEl.innerHTML = `<input type="text" maxlength="40" placeholder="和游戏里完全一样的名字" value="${esc(current)}"> <button>保存</button>`;
      const input = nameEl.querySelector('input')!;
      input.focus(); input.select();
      const save = () => api.invoke('char:rename', id, input.value);
      nameEl.querySelector('button')!.onclick = save;
      input.onkeydown = (ev) => { if (ev.key === 'Enter') save(); if (ev.key === 'Escape') stRender(); };
    }
  });

  // Appearance
  const presets = $('#presets');
  for (const name of Object.keys(stStatic.presets)) {
    const b = document.createElement('button');
    b.textContent = ST_PRESET_NAMES[name] || name; b.dataset.preset = name;
    b.onclick = () => api.invoke('appearance:preset', name);
    presets.appendChild(b);
  }
  const fontSel = $('#ap-fontFamily') as HTMLSelectElement;
  fontSel.innerHTML = ST_FONTS.map((f) => `<option value="${esc(f)}" style="font-family:'${esc(f)}'">${esc(f)}</option>`).join('');
  fontSel.onchange = () => patchAppearance({ fontFamily: fontSel.value });
  for (const key of ST_RANGES) {
    const el = $(`#ap-${key}`) as HTMLInputElement;
    el.oninput = () => { stSetLabel(key, parseFloat(el.value)); patchAppearance({ [key]: parseFloat(el.value) } as any); };
  }
  for (const key of ST_COLORS) {
    const el = $(`#ap-${key}`) as HTMLInputElement;
    el.oninput = () => patchAppearance({ [key]: el.value } as any);
  }
  for (const key of ST_CHECKS) {
    const el = $(`#ap-${key}`) as HTMLInputElement;
    el.onchange = () => patchAppearance({ [key]: el.checked } as any);
  }
  $('#updateCheck').onclick = () => api.invoke('update:check');
  $('#updateInstall').onclick = () => api.invoke('update:install');
  $('#ovSize').onclick = async () => {
    const r = await api.invoke('window:setOverlaySize',
      parseInt(($('#ovW') as HTMLInputElement).value, 10), parseInt(($('#ovH') as HTMLInputElement).value, 10));
    // Show the size it actually ended up (minimum 220 x 160).
    if (r) { ($('#ovW') as HTMLInputElement).value = String(r.width); ($('#ovH') as HTMLInputElement).value = String(r.height); }
  };

  // Builds
  $('#importBtn').onclick = stImport;
  $('#buildList').addEventListener('click', stOnBuildClick);
  ($('#pinSkillSet') as HTMLSelectElement).onchange = (e) => {
    const v = (e.target as HTMLSelectElement).value;
    patch({ pinnedSkillSet: v === 'auto' ? null : parseInt(v, 10) });
  };
  ($('#pinTreeSpec') as HTMLSelectElement).onchange = (e) => {
    const v = (e.target as HTMLSelectElement).value;
    patch({ pinnedTreeSpec: v === 'auto' ? null : parseInt(v, 10) });
  };

  // Guide
  for (const key of ST_GUIDE_CHECKS) {
    const el = $(`#g-${key}`) as HTMLInputElement;
    el.onchange = () => patch({ guide: { [key]: el.checked } });
  }
  stFillActs();
  const actSel = $('#g-act') as HTMLSelectElement;
  actSel.onchange = () => api.invoke('guide:setAct', parseInt(actSel.value, 10));
  $('#resetAct').onclick = () => { if (confirm('把当前章节的所有步骤都取消勾选？')) api.invoke('guide:resetAct'); };
  $('#resetAll').onclick = () => { if (confirm('重置全部进度，回到第 1 章？')) api.invoke('guide:resetAll'); };
  $('#resetQuests').onclick = () => { if (confirm('清除所有任务奖励的勾选？')) api.invoke('quests:reset'); };

  // Guide sources
  const guideAction = (channel: string, busyText: string) => async () => {
    const msg = $('#guideMsg');
    msg.textContent = busyText;
    const res = await api.invoke<{ ok: boolean; message?: string; error?: string }>(channel);
    msg.textContent = res.ok ? `✓ ${res.message}` : res.error === '已取消。' ? '' : `✗ ${res.error}`;
  };
  $('#guideXile').onclick = guideAction('guide:updateXile', '正在从 GitHub 下载…');
  $('#guideImport').onclick = guideAction('guide:import', '');
  $('#guideExport').onclick = guideAction('guide:export', '');
  const resetGuide = guideAction('guide:resetBuiltIn', '');
  $('#guideReset').onclick = () => { if (confirm('换回插件自带的路线？你导入或录制的章节会被删掉（想保留的话先导出）。')) resetGuide(); };

  // Recording
  $('#recFolder').onclick = () => api.invoke('rec:openFolder');
  $('#recNew').onclick = async () => { await api.invoke('rec:newSession'); $('#recMsg').textContent = '✓ 你在游戏里的下一个动作会开始一个新文件。'; };
  $('#recAdd').onclick = async () => {
    const res = await api.invoke<{ ok: boolean; message?: string; error?: string }>('guide:addRecorded');
    $('#recMsg').textContent = res.ok ? `✓ ${res.message}` : `✗ ${res.error}`;
  };
  $('#recList').addEventListener('click', async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-file]');
    if (btn && confirm('删除这段录制？')) { await api.invoke('rec:delete', btn.dataset.file); stLoadRecordings(); }
  });
  $('#unknownZones').addEventListener('change', (e) => {
    const input = e.target as HTMLInputElement;
    if (input.dataset.code) api.invoke('zones:rename', input.dataset.code, input.value);
  });
  document.querySelector<HTMLButtonElement>('.side button[data-tab="recording"]')!.addEventListener('click', stLoadRecordings);
  stLoadRecordings();

  // Hotkeys
  stBuildHotkeys();

  stRender();
}

function stFillActs() {
  const actSel = $('#g-act') as HTMLSelectElement;
  actSel.innerHTML = stStatic.acts.map((a, i) => `<option value="${i}">${esc(actLabel(a))}</option>`).join('');
  actSel.value = String(stSnap.settings.guide.currentAct);
}

interface RecSummary {
  file: string; startedAt: number; endedAt: number; zones: number; uniqueZones: number;
  unknownZones: { code: string; name: string }[]; deaths: number; notes: number; levelFrom: number; levelTo: number;
}

async function stLoadRecordings() {
  const list = await api.invoke<RecSummary[]>('rec:list');
  const fmtTime = (ms: number) => { const m = Math.round(ms / 60000); return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`; };
  $('#recList').innerHTML = list.length ? list.map((r) => `
    <div class="build">
      <div class="name">${esc(new Date(r.startedAt).toLocaleString())} · ${fmtTime(r.endedAt - r.startedAt)}</div>
      <div class="meta">换区 ${r.zones} 次（${r.uniqueZones} 个不同区域）· 死亡 ${r.deaths} 次 · 笔记 ${r.notes} 条${r.levelTo ? ` · 等级 ${r.levelFrom}→${r.levelTo}` : ''}${r.unknownZones.length ? ` · <b>${r.unknownZones.length} 个新区域</b>` : ''}<br>${esc(r.file)}</div>
      <div class="buttons"><button class="danger" data-file="${esc(r.file)}">删除</button></div>
    </div>`).join('') : '<p class="help">还没有录制。在上面打开录制，然后开始玩。</p>';

  const unknown = new Map<string, string>();
  for (const r of list) for (const z of r.unknownZones) unknown.set(z.code, z.name);
  $('#unknownZones').innerHTML = unknown.size ? [...unknown.entries()].map(([code, name]) =>
    `<div class="hotkey"><label><code>${esc(code)}</code></label><input type="text" data-code="${esc(code)}" value="${esc(name)}" placeholder="游戏里显示的区域名"></div>`).join('')
    : '<p class="help">暂时没有。</p>';
}

function stSetLabel(key: string, value: number) {
  const label = document.getElementById(`v-${key}`);
  if (!label) return;
  label.textContent = key === 'fontSize' || key === 'cornerRadius' ? `${value}px` : key === 'lineHeight' ? value.toFixed(2) : `${value}%`;
}

function stRender() {
  const s = stSnap.settings;

  // General
  const upd = stSnap.update;
  const upEl = $('#updateStatus');
  upEl.className = `status ${upd?.state === 'error' ? 'bad' : 'ok'}`;
  upEl.textContent = upd ? `当前版本 ${upd.current}。${upd.message}` : '';
  $('#updateInstall').classList.toggle('hidden', upd?.state !== 'ready');
  ($('#updateCheck') as HTMLButtonElement).disabled = !upd || upd.state === 'disabled' || upd.state === 'checking' || upd.state === 'downloading';

  const status = $('#clientStatus');
  status.className = `status ${stSnap.status.clientTxt.ok ? 'ok' : 'bad'}`;
  status.textContent = stSnap.status.clientTxt.ok ? `✓ 区域追踪已开启。${s.lastZone ? `最后进入的区域：${s.lastZone.name}。` : ''}` : stSnap.status.clientTxt.message;
  ($('#clientPath') as HTMLInputElement).value = s.clientTxtPath || '（还没设置）';
  const actName = (i: number) => { const a = stStatic.acts[i]; return a ? actLabel(a) : ''; };
  const buildName = (id: string | null) => s.builds.find((b) => b.id === id)?.name || '没有 build';
  const editing = (sel: string) => !!document.activeElement && $(sel).contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
  if (!editing('#charList')) $('#charList').innerHTML = s.characters.map((c) => {
    const active = c.id === s.activeCharacterId;
    const live = active ? { ...c, name: s.character.name, className: s.character.className, level: s.character.level, currentAct: s.guide.currentAct, activeBuildId: s.activeBuildId } : c;
    return `<div class="build ${active ? 'active' : ''}">
      <div class="name">${esc(charName(live))} ${active ? '<span class="help">（当前）</span>' : ''}${c.seenOnly ? ' <span class="help">（日志里见过）</span>' : ''}</div>
      <div class="meta">${esc(live.className || '职业未知')} · ${live.level} 级 · ${esc(actName(live.currentAct))} · ${esc(buildName(live.activeBuildId))}</div>
      <div class="buttons">
        ${active ? '' : `<button data-cact="switch" data-id="${esc(c.id)}">切换到这个角色</button>`}
        <button data-cact="rename" data-id="${esc(c.id)}">改名</button>
        <button data-cact="delete" data-id="${esc(c.id)}" class="danger">删除</button>
      </div></div>`;
  }).join('');
  const lvl = $('#charLevel') as HTMLInputElement;
  if (document.activeElement !== lvl) lvl.value = String(s.character.level);

  // Appearance (don't overwrite a control the user is dragging right now)
  const a = { ...s.appearance, ...stPendingAppearance };
  applyAppearance(a, $('#preview'));
  document.querySelectorAll<HTMLButtonElement>('#presets button').forEach((b) => b.classList.toggle('on', b.dataset.preset === s.appearance.preset));
  const fontSel = $('#ap-fontFamily') as HTMLSelectElement;
  if (!ST_FONTS.includes(a.fontFamily)) fontSel.insertAdjacentHTML('beforeend', `<option>${esc(a.fontFamily)}</option>`);
  fontSel.value = a.fontFamily;
  for (const key of ST_RANGES) {
    const el = $(`#ap-${key}`) as HTMLInputElement;
    if (document.activeElement !== el) el.value = String(a[key]);
    stPaintRange(el);
    stSetLabel(key, a[key] as number);
  }
  for (const key of ST_COLORS) {
    const el = $(`#ap-${key}`) as HTMLInputElement;
    if (document.activeElement !== el) el.value = String(a[key]);
  }
  for (const key of ST_CHECKS) ($(`#ap-${key}`) as HTMLInputElement).checked = !!a[key];
  if (s.overlayBounds) {
    const w = $('#ovW') as HTMLInputElement, h = $('#ovH') as HTMLInputElement;
    if (document.activeElement !== w) w.value = String(s.overlayBounds.width);
    if (document.activeElement !== h) h.value = String(s.overlayBounds.height);
  }

  // Builds
  if (!editing('#buildList')) $('#buildList').innerHTML = s.builds.length ? s.builds.map((b) => `
    <div class="build ${b.id === s.activeBuildId ? 'active' : ''}">
      <div class="name">${esc(b.name)} ${b.id === s.activeBuildId ? '<span class="help">（当前）</span>' : ''}</div>
      <div class="meta">${esc(b.source)} · ${esc(b.ascendancy || b.className || '职业未知')} · ${b.skillSets.length} 套宝石 · ${b.treeSpecs.length} 个天赋树 · ${b.notes.length} 段笔记<br>${esc(b.origin)}</div>
      <div class="buttons">
        ${b.id === s.activeBuildId ? '' : `<button data-act="activate" data-id="${esc(b.id)}">用这个 build</button>`}
        <button data-act="rename" data-id="${esc(b.id)}">改名</button>
        <button data-act="delete" data-id="${esc(b.id)}" class="danger">删除</button>
      </div>
    </div>`).join('') : '<p class="help">还没有 build。</p>';

  const build = stSnap.activeBuild;
  $('#activeBuildBox').classList.toggle('hidden', !build);
  if (build) {
    const fill = (sel: HTMLSelectElement, titles: string[], pinned: number | null, auto: number) => {
      sel.innerHTML = `<option value="auto">自动（现在：${esc(titles[auto] ?? '无')}）</option>` +
        titles.map((t, i) => `<option value="${i}">${esc(t)}</option>`).join('');
      sel.value = pinned === null ? 'auto' : String(pinned);
    };
    fill($('#pinSkillSet') as HTMLSelectElement, build.skillSets.map((x) => x.title), s.pinnedSkillSet, stSnap.auto.skillSet);
    fill($('#pinTreeSpec') as HTMLSelectElement, build.treeSpecs.map((x) => x.title), s.pinnedTreeSpec, stSnap.auto.treeSpec);
  }

  // Guide
  for (const key of ST_GUIDE_CHECKS) ($(`#g-${key}`) as HTMLInputElement).checked = !!(s.guide as any)[key];
  ($('#g-act') as HTMLSelectElement).value = String(s.guide.currentAct);

  // Guide source + recording
  const when = stSnap.guide.updatedAt ? ` · ${new Date(stSnap.guide.updatedAt).toLocaleDateString()} 修改` : '';
  $('#guideSource').textContent = `正在使用：${stSnap.guide.source} · ${stSnap.guide.actCount} 章${when}`;
  $('#noteKey').textContent = s.hotkeys.addNote || '（没有设置快捷键）';

  // Hotkeys
  for (const [name, accel] of Object.entries(s.hotkeys)) {
    const el = document.getElementById(`hk-${name}`) as HTMLInputElement | null;
    if (el && !el.classList.contains('recording')) el.value = accel || '（无）';
  }
  const errs = $('#hotkeyErrors');
  errs.innerHTML = stSnap.status.hotkeyErrors.map(esc).join('<br>');
  errs.classList.toggle('hidden', stSnap.status.hotkeyErrors.length === 0);
}

async function stImport() {
  const input = ($('#importInput') as HTMLTextAreaElement).value;
  const btn = $('#importBtn') as HTMLButtonElement;
  const status = $('#importStatus');
  btn.disabled = true; status.textContent = '正在导入…（攻略网站可能要几秒）';
  const res = await api.invoke<{ ok: boolean; name?: string; error?: string }>('build:import', input);
  btn.disabled = false;
  if (res.ok) {
    status.textContent = `✓ 已导入「${res.name}」，现在是当前 build。`;
    ($('#importInput') as HTMLTextAreaElement).value = '';
  } else {
    status.textContent = `✗ ${res.error}`;
  }
}

function stOnBuildClick(e: MouseEvent) {
  const el = (e.target as HTMLElement).closest<HTMLElement>('button[data-act]');
  if (!el) return;
  const id = el.dataset.id!;
  if (el.dataset.act === 'activate') api.invoke('build:activate', id);
  if (el.dataset.act === 'delete' && confirm('删除这个 build？')) api.invoke('build:delete', id);
  if (el.dataset.act === 'rename') {
    const card = el.closest('.build')!;
    const nameEl = card.querySelector('.name') as HTMLElement;
    const current = stSnap.settings.builds.find((b) => b.id === id)?.name || '';
    nameEl.innerHTML = `<input type="text" value="${esc(current)}" maxlength="80"> <button>保存</button>`;
    const input = nameEl.querySelector('input')!;
    input.focus(); input.select();
    const save = () => api.invoke('build:rename', id, input.value);
    nameEl.querySelector('button')!.onclick = save;
    input.onkeydown = (ev) => { if (ev.key === 'Enter') save(); if (ev.key === 'Escape') stRender(); };
  }
}

// ---- hotkey recording ----

const ST_KEY_NAMES: Record<string, string> = {
  ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down',
  ' ': 'Space', Escape: 'Esc', PageUp: 'PageUp', PageDown: 'PageDown', Home: 'Home', End: 'End',
  Insert: 'Insert', Delete: 'Delete', Enter: 'Enter', Tab: 'Tab',
};

/** Converts a browser key event to an Electron accelerator like "Ctrl+Shift+L". */
function stAccelerator(e: KeyboardEvent): string | null {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return null;
  let key = ST_KEY_NAMES[e.key] ?? e.key;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (/^Numpad\d$/.test(e.code)) key = 'num' + e.code.slice(6);
  else if (/^F\d{1,2}$/.test(e.key)) key = e.key;
  else if (key.length === 1) key = key.toUpperCase();
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean) as string[];
  if (!mods.length && !/^F\d{1,2}$/.test(key)) return null; // plain keys would block the game
  return [...mods, key].join('+');
}

function stBuildHotkeys() {
  const list = $('#hotkeyList');
  list.innerHTML = Object.entries(ST_HOTKEY_LABELS).map(([name, label]) =>
    `<div class="hotkey"><label>${esc(label)}</label><input type="text" id="hk-${name}" readonly></div>`).join('');
  for (const name of Object.keys(ST_HOTKEY_LABELS)) {
    const el = $(`#hk-${name}`) as HTMLInputElement;
    el.onfocus = () => { el.classList.add('recording'); el.value = '按下按键…'; };
    el.onblur = () => { el.classList.remove('recording'); stRender(); };
    el.onkeydown = (e) => {
      e.preventDefault();
      if (e.key === 'Backspace') { patch({ hotkeys: { [name]: '' } }); el.blur(); return; }
      const accel = stAccelerator(e);
      if (!accel) { el.value = '要加上 Ctrl、Alt 或 Shift…'; return; }
      const taken = Object.entries(stSnap.settings.hotkeys).find(([n, v]) => n !== name && v === accel);
      if (taken) { el.value = `已被占用：${ST_HOTKEY_LABELS[taken[0]]}`; return; }
      patch({ hotkeys: { [name]: accel } });
      el.blur();
    };
  }
}

stInit();
