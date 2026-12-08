// Overlay window: act guide, gems, notes and quest rewards.

let ovStatic: StaticData;
let ovSnap: Snapshot;
const ovOpenZones = new Set<string>(); // later zones opened in the route list
let ovLastCurrentKey = ''; // what the auto-scroll last brought into view
let ovNoteIndex = 0;
let ovShowAllRewards = false;

async function ovInit() {
  ovStatic = await api.invoke<StaticData>('static:get');
  ovSnap = await api.invoke<Snapshot>('state:get');
  api.on('state', async (snap: Snapshot) => {
    // The guide was updated/imported: fetch the new acts before drawing.
    if (snap.guide.version !== ovSnap.guide.version) ovStatic = await api.invoke<StaticData>('static:get');
    ovSnap = snap; ovRender();
  });

  $('#actPrev').onclick = () => api.invoke('guide:setAct', ovSnap.settings.guide.currentAct - 1);
  $('#actNext').onclick = () => api.invoke('guide:setAct', ovSnap.settings.guide.currentAct + 1);
  $('#btnTree').onclick = () => api.invoke('window:toggleTree');
  $('#btnSettings').onclick = () => api.invoke('window:openSettings');
  $('#btnHide').onclick = () => api.invoke('window:hideOverlay');
  // The rail starts collapsed every time the overlay opens; the chevron opens and closes it.
  $('#btnRail').onclick = () => {
    const collapsed = $('#rail').classList.toggle('collapsed');
    $('#btnRail').setAttribute('aria-expanded', String(!collapsed));
    $('#btnRail').title = collapsed ? '展开按钮栏' : '收起按钮栏';
  };
  document.querySelectorAll<HTMLButtonElement>('.rail .tabs button').forEach((b) => {
    b.onclick = () => api.invoke('settings:patch', { overlayTab: b.dataset.tab });
  });

  // Clicks inside the content are handled by delegation, so re-rendering never loses handlers.
  $('#content').addEventListener('click', ovOnContentClick);
  $('#charBtn').onclick = (e) => {
    e.stopPropagation();
    const menu = $('#charMenu');
    menu.classList.toggle('hidden');
    if (!menu.classList.contains('hidden')) ovRenderCharMenu();
  };
  $('#charMenu').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-char]');
    if (!b) return;
    const id = b.dataset.char!;
    if (id === '__new') api.invoke('char:new');
    else if (id === '__manage') api.invoke('window:openSettings', 'general');
    else api.invoke('char:switch', id);
    $('#charMenu').classList.add('hidden');
  });
  document.addEventListener('click', (e) => {
    if (!(e.target as HTMLElement).closest('#charMenu')) $('#charMenu').classList.add('hidden');
  });
  ovSetupGrip();
  ovRender();
}

function ovOnContentClick(e: MouseEvent) {
  const el = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
  if (!el) return;
  const s = ovSnap.settings;
  const act = el.dataset.action;
  const arg = el.dataset.arg;
  if (act === 'step' && arg) api.invoke('guide:toggleStep', arg);
  if (act === 'zone' && arg) { if (ovOpenZones.has(arg)) ovOpenZones.delete(arg); else ovOpenZones.add(arg); ovRender(); }
  if (act === 'quest' && arg) api.invoke('quests:toggle', arg);
  if (act === 'allRewards') { ovShowAllRewards = !ovShowAllRewards; ovRender(); }
  if (act === 'import') api.invoke('window:openSettings', 'builds');
  if (act === 'newChar') api.invoke('char:new');
  if (act === 'setAuto') api.invoke('settings:patch', { pinnedSkillSet: null });
  if (act === 'setPrev' || act === 'setNext') {
    const build = ovSnap.activeBuild;
    if (!build) return;
    const n = build.skillSets.length;
    const cur = s.pinnedSkillSet ?? ovSnap.auto.skillSet;
    const next = (cur + (act === 'setNext' ? 1 : -1) + n) % n;
    api.invoke('settings:patch', { pinnedSkillSet: next });
  }
  if (act === 'notePrev' || act === 'noteNext') {
    const n = ovSnap.activeBuild?.notes.length || 1;
    ovNoteIndex = (ovNoteIndex + (act === 'noteNext' ? 1 : -1) + n) % n;
    ovRender();
  }
}

function ovRender() {
  if (!ovSnap || !ovStatic) return;
  const s = ovSnap.settings;
  applyAppearance(s.appearance);

  const act = ovStatic.acts[s.guide.currentAct];
  const done = new Set(s.guide.completed);
  $('#actTitle').textContent = act ? actLabel(act) : '';
  $('#recDot').classList.toggle('hidden', !s.guide.record);
  $('#zoneLabel').textContent = s.lastZone ? s.lastZone.name : '等待进入区域…';
  $('#charBtn').textContent = s.activeCharacterId
    ? `${charName(s.character)}${s.character.level > 1 ? `，${s.character.level} 级` : ''} ▾`
    : '没有角色 ▾';
  if (!$('#charMenu').classList.contains('hidden')) ovRenderCharMenu();
  const total = act?.steps.length || 1;
  const doneCount = act ? act.steps.filter((st) => done.has(st.id)).length : 0;
  ($('#progressBar') as HTMLElement).style.width = `${Math.round((doneCount / total) * 100)}%`;

  document.querySelectorAll<HTMLButtonElement>('.rail .tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === s.overlayTab));

  const banner = $('#banner');
  const messages: string[] = [];
  if (ovSnap.status.clickThrough) messages.push(`鼠标穿透已打开：按 ${esc(s.hotkeys.clickThrough)} 才能再点提醒框。`);
  if (!ovSnap.status.clientTxt.ok) messages.push(`区域追踪没开：${esc(ovSnap.status.clientTxt.message)}`);
  for (const err of ovSnap.status.hotkeyErrors) messages.push(`快捷键有问题：${esc(err)}`);
  if (ovSnap.update?.state === 'ready') messages.push(`新版本 ${esc(ovSnap.update.version || '')} 已下载：右键托盘图标 → 重启并更新（或者退出时自动安装）。`);
  banner.innerHTML = messages.join('<br>');
  banner.classList.toggle('hidden', messages.length === 0);

  const content = $('#content');
  const scrollTop = content.scrollTop;
  if (s.overlayTab === 'guide' && !s.activeCharacterId) content.innerHTML = `<div class="empty">还没有加载角色。<br><br>
    <b>新角色：</b>直接开始玩。走到 The Riverbank 时会自动识别，第一次升级时记下名字。<br><br>
    <b>已有角色：</b>在上面的角色菜单里选，或者继续玩，下次升级时会自动识别。<br><br>
    <b>不想等识别 / 没在玩游戏：</b>点下面的按钮手动建一个角色，就能直接看路线、手动点步骤。<br>
    <button class="more" data-action="newChar">+ 新角色（手动开始）</button></div>`;
  else if (s.overlayTab === 'guide') content.innerHTML = ovGuideHtml(act, done);
  else if (s.overlayTab === 'gems') content.innerHTML = ovGemsHtml();
  else if (s.overlayTab === 'notes') content.innerHTML = ovNotesHtml();
  else content.innerHTML = ovRewardsHtml();

  // Bring the current step into view only when it changes (a step ticked, a new zone, another
  // tab). Opening or closing a zone row keeps your scroll position.
  const cur = s.overlayTab === 'guide' ? content.querySelector<HTMLElement>('.step.current') : null;
  const key = `${s.overlayTab}|${s.guide.currentAct}|${cur?.dataset.arg || ''}`;
  if (key !== ovLastCurrentKey) {
    ovLastCurrentKey = key;
    cur?.scrollIntoView({ block: 'nearest' });
  } else {
    content.scrollTop = scrollTop;
  }
}

function ovCharLevel(): number {
  const s = ovSnap.settings;
  return s.activeCharacterId ? s.character.level || 1 : 1;
}

/** A gem step whose gem the character can't use yet. */
function ovGemWaiting(st: GuideStep): boolean {
  return !!st.gemLevel && GEM_REQ_LEVEL[st.gemLevel] > ovCharLevel();
}

/**
 * Gem steps already passed on the route but not ticked: from earlier acts, and earlier in this
 * act. Each shows the level it needs; once you're high enough it lights up.
 */
function ovPendingGemsHtml(act: GuideAct, passed: GuideStep[], done: Set<string>): string {
  const g = ovSnap.settings.guide;
  const earlier = ovStatic.acts.slice(0, g.currentAct).flatMap((a) => a.steps);
  const pending = [...earlier, ...passed].filter((st) => (st.gemLevel || 0) > 1 && !done.has(st.id));
  if (!pending.length) return '';
  const lvl = ovCharLevel();
  const rows = pending.map((st) => {
    const need = GEM_REQ_LEVEL[st.gemLevel!];
    const ready = need <= lvl;
    return `<div class="pgem ${ready ? 'ready' : ''}" data-action="step" data-arg="${esc(st.id)}">
      <span class="pdesc">${esc(st.description)}</span>
      <span class="pneed">${ready ? '现在可以装了，装好点这里' : `需要 ${need} 级，现在 ${lvl} 级`}</span></div>`;
  }).join('');
  return `<div class="pending-gems"><div class="zone-head">待装备</div>${rows}</div>`;
}

function ovRenderCharMenu() {
  const s = ovSnap.settings;
  const actName = (i: number) => { const a = ovStatic.acts[i]; return a ? actLabel(a) : ''; };
  const sorted = [...s.characters].sort((a, b) => Number(!!a.seenOnly) - Number(!!b.seenOnly) || b.updatedAt - a.updatedAt);
  $('#charMenu').innerHTML = sorted.map((c) => {
    const active = c.id === s.activeCharacterId;
    const level = active ? s.character.level : c.level;
    const act = active ? s.guide.currentAct : c.currentAct;
    return `<button data-char="${esc(c.id)}" class="${active ? 'active' : ''}">${active ? '✓ ' : ''}${esc(active ? charName(s.character) : charName(c))}
      <div class="sub">${c.seenOnly ? '在日志里见过（不会自动切换）' : `${esc(c.className || '')} ${level} 级 · ${esc(actName(act))}`}</div></button>`;
  }).join('') + '<hr><button data-char="__new">+ 新角色</button><button data-char="__manage">管理角色…</button>';
}

const OV_ICON: Record<string, string> = {
  kill_boss: '<svg viewBox="0 0 24 24" aria-label="Boss"><path d="M12 3a7 7 0 0 0-7 7c0 2.4 1.2 4 3 5v3h8v-3c1.8-1 3-2.6 3-5a7 7 0 0 0-7-7z"/><circle cx="9.5" cy="10.5" r="1.4"/><circle cx="14.5" cy="10.5" r="1.4"/><path d="M10 18v3M14 18v3"/></svg>',
  waypoint: '<svg viewBox="0 0 24 24" aria-label="Waypoint"><path d="M12 21s-6-5.6-6-11a6 6 0 0 1 12 0c0 5.4-6 11-6 11z"/><circle cx="12" cy="10" r="2.2"/></svg>',
};

/** One step row: ring, text, a small icon for bosses and waypoints, reward and hints underneath. */
function ovStepHtml(st: GuideStep, done: Set<string>, current: boolean): string {
  const g = ovSnap.settings.guide;
  const type = ovStatic.stepTypes[st.type];
  const cls = ['step', done.has(st.id) ? 'done' : '', current ? 'current' : '', st.type === 'optional' ? 'optional' : '', ovGemWaiting(st) ? 'waiting' : ''].join(' ');
  const need = st.gemLevel ? GEM_REQ_LEVEL[st.gemLevel] : 0;
  const gemBadge = need > 1 ? `<span class="gemreq">角色 ${need} 级可装</span>` : '';
  const sub = [g.showHints && st.hint, g.showHints && st.optionalNote, g.showHints && st.layoutTip].filter(Boolean).map((t) => esc(t)).join('<br>');
  return `<div class="${cls}" data-action="step" data-arg="${esc(st.id)}">
    <span class="mark" style="--type:${esc(type?.color || '')}" title="${esc(type?.label || st.type)}"></span>
    <span class="text"><span class="desc">${esc(st.description)}</span>${OV_ICON[st.type] ? `<span class="ticon">${OV_ICON[st.type]}</span>` : ''}${gemBadge}
      ${st.reward ? `<div class="reward">${esc(st.reward)}</div>` : ''}
      ${sub ? `<div class="sub">${sub}</div>` : ''}</span>
  </div>`;
}

/**
 * The route: the current zone's steps on a thin line, every later zone as one row with its
 * step count (click to open it). Earlier zones only show when "steps I've done" is on.
 */
function ovGuideHtml(act: GuideAct | undefined, done: Set<string>): string {
  if (!act) return '<div class="empty">没有路线数据。</div>';
  const g = ovSnap.settings.guide;
  const steps = act.steps.filter((st) => g.showOptional || st.type !== 'optional');
  // Optional steps never hold you back: "current" is the first required step not done yet.
  // Undone optional steps stay visible (and clickable) in their zone.
  // Gem steps that need a higher character level don't hold you back either: once you've
  // passed one without ticking it, it waits in the "待装备" box and lights up when you can use it.
  const required = (st: GuideStep) => st.type !== 'optional' && !((st.gemLevel || 0) > 1);
  // You're at the first open required step after the last one you ticked. Steps you skipped
  // earlier stay open (and clickable) in their zone, but don't pull you back.
  let lastDone = -1;
  steps.forEach((st, i) => { if (done.has(st.id)) lastDone = i; });
  const openReq = (st: GuideStep) => !done.has(st.id) && required(st);
  let currentIdx = steps.findIndex((st, i) => i > lastDone && openReq(st));
  if (currentIdx === -1) currentIdx = steps.findIndex(openReq);
  if (currentIdx === -1) {
    const next = ovStatic.acts[g.currentAct + 1];
    return `<div class="empty">这一章完成了。${next ? `下一章：${esc(next.actName)}。走进它的第一个区域时会自动切换，也可以点上面的 ›。` : '这是最后一章了，终局加油。'}</div>`;
  }
  // Group consecutive steps by zone (the route can revisit a zone later, which is a new group).
  const groups: { key: string; zone: string; steps: GuideStep[] }[] = [];
  steps.forEach((st, i) => {
    const last = groups[groups.length - 1];
    if (last && last.zone === st.zone) last.steps.push(st);
    else groups.push({ key: `${st.zone}#${i}`, zone: st.zone, steps: [st] });
  });
  const current = steps[currentIdx];
  const curGroup = groups.findIndex((gr) => gr.steps.includes(current));

  let html = ovPendingGemsHtml(act, steps.slice(0, currentIdx), done);
  groups.forEach((gr, gi) => {
    const left = gr.steps.filter((st) => !done.has(st.id) && (gi >= curGroup || required(st))).length;
    if (gi === curGroup) {
      const shown = g.showCompleted ? gr.steps : gr.steps.filter((st) => !done.has(st.id));
      html += `<div class="zone-head here">${esc(gr.zone)}</div><div class="route">${shown.map((st) => ovStepHtml(st, done, st === current)).join('')}</div>`;
      return;
    }
    if (gi < curGroup && !g.showCompleted && left === 0) return;
    const open = ovOpenZones.has(gr.key);
    const count = gi < curGroup && left === 0 ? '已完成' : `${left} 步`;
    html += `<button class="zone-row${open ? ' open' : ''}${gi < curGroup ? ' past' : ''}" data-action="zone" data-arg="${esc(gr.key)}">
      <span class="chev">›</span><span class="zname">${esc(gr.zone)}</span><span class="zcount">${count}</span></button>`;
    if (open) html += `<div class="route sub-route">${gr.steps.map((st) => ovStepHtml(st, done, false)).join('')}</div>`;
  });
  return html;
}

function ovNoBuild(what: string) {
  return `<div class="empty">还没有导入 build。<br>导入 PoB 代码，或 Maxroll / Mobalytics 攻略链接，就能在这里看到${what}。<br><button data-action="import">导入 build</button></div>`;
}

function ovGemsHtml(): string {
  const build = ovSnap.activeBuild;
  if (!build) return ovNoBuild('宝石搭配');
  if (!build.skillSets.length) return '<div class="empty">这个 build 里没有宝石搭配。</div>';
  const pinned = ovSnap.settings.pinnedSkillSet;
  const idx = Math.min(pinned ?? ovSnap.auto.skillSet, build.skillSets.length - 1);
  const set = build.skillSets[idx];
  let html = `<div class="switcher">
    <button class="icon" data-action="setPrev">‹</button>
    <span class="title" title="${esc(set.title)}">${esc(set.title)}</span>
    <button class="icon" data-action="setNext">›</button>
    <button class="chip ${pinned === null ? 'on' : ''}" data-action="setAuto" title="按你现在的章节和等级自动选">自动</button>
  </div>`;
  for (const group of set.groups) {
    html += `<div class="group">${group.label ? `<div class="label">${esc(group.label)}</div>` : ''}`;
    group.gems.forEach((gem, i) => {
      const main = !gem.support && i === group.gems.findIndex((x) => !x.support);
      html += `<div class="gem ${gem.support ? 'support' : ''} ${main ? 'active' : ''}"><span>${gem.support ? '+ ' : ''}${esc(gem.name)}</span>${gem.level ? `<span class="lvl">${gem.level}</span>` : ''}</div>`;
    });
    html += '</div>';
  }
  return html;
}

function ovNotesHtml(): string {
  const build = ovSnap.activeBuild;
  if (!build) return ovNoBuild('攻略笔记');
  if (!build.notes.length) return '<div class="empty">这个 build 里没有笔记。</div>';
  ovNoteIndex = Math.min(ovNoteIndex, build.notes.length - 1);
  const note = build.notes[ovNoteIndex];
  return `<div class="switcher">
      <button class="icon" data-action="notePrev">‹</button>
      <span class="title">${esc(note.title)} <span class="muted">(${ovNoteIndex + 1}/${build.notes.length})</span></span>
      <button class="icon" data-action="noteNext">›</button>
    </div>
    <div class="notes">${renderNotes(note.content)}</div>`;
}

function ovRewardsHtml(): string {
  const checked = new Set(ovSnap.settings.questsChecked);
  const acts = ovStatic.quests.acts;
  const all = acts.flatMap((a) => a.steps);
  const sum = (re: RegExp, onlyChecked: boolean) => all
    .filter((st) => !onlyChecked || checked.has(st.id))
    .reduce((n, st) => n + (parseInt((re.exec(st.text) || [])[1] || '0', 10)), 0);
  const passives = /\+(\d+) passive skill points/i;
  const spirit = /\+(\d+) spirit/i;
  const res = /\+(\d+)% \w+ resistance/i;

  let html = `<div class="totals">
    <div><b>${sum(passives, true)}/${sum(passives, false)}</b>Passive 点</div>
    <div><b>${sum(spirit, true)}/${sum(spirit, false)}</b>Spirit</div>
    <div><b>${sum(res, true)}/${sum(res, false)}%</b>抗性</div>
  </div>
  <button class="more" data-action="allRewards">${ovShowAllRewards ? '只看当前章节' : '显示全部章节'}</button>`;

  const current = ovSnap.settings.guide.currentAct;
  acts.forEach((a, i) => {
    if (!ovShowAllRewards && i !== current) return;
    html += `<div class="zone-head here">${esc(a.title)}</div><div class="qsum">${esc(a.summary)}</div>`;
    for (const st of a.steps) {
      html += `<div class="step ${checked.has(st.id) ? 'done' : ''}" data-action="quest" data-arg="${esc(st.id)}">
        <span class="mark"></span><span class="text"><span class="desc">${esc(st.text)}</span>
        ${(st.notes || []).map((n) => `<div class="sub">• ${esc(n)}</div>`).join('')}</span></div>`;
    }
  });
  return html;
}

/** Bottom-right grip: drag to resize (transparent windows can't use the normal Windows border). */
function ovSetupGrip() {
  const grip = $('#grip');
  let startX = 0, startY = 0, startW = 0, startH = 0, active = false;
  grip.addEventListener('pointerdown', (e) => {
    active = true; startX = e.screenX; startY = e.screenY;
    startW = window.innerWidth; startH = window.innerHeight;
    grip.setPointerCapture(e.pointerId);
  });
  grip.addEventListener('pointermove', (e) => {
    if (!active) return;
    api.invoke('window:setOverlaySize', startW + (e.screenX - startX), startH + (e.screenY - startY));
  });
  const stop = () => { active = false; };
  grip.addEventListener('pointerup', stop);
  grip.addEventListener('pointercancel', stop);
}

ovInit();
