// Passive tree window: draws the PoE2 tree and highlights the active build's nodes.

interface TreePayload {
  svg: string;
  viewBox: { x: number; y: number; w: number; h: number };
  specTitles: string[];
  specIndex: number;
  activeNodes: string[];
  addedNodes: string[];
  activeConnections: string[];
  addedConnections: string[];
  ascendancyKey: string | null;
  highlights: { id: string; name: string; kind: string; stats: string[]; isNew: boolean }[];
}

let trSnap: Snapshot;
let trData: TreePayload | null = null;
let trSvg: SVGSVGElement | null = null;
let trView = { x: 0, y: 0, w: 1, h: 1 };
let trSvgLoaded = false;

async function trInit() {
  trSnap = await api.invoke<Snapshot>('state:get');
  applyAppearance(trSnap.settings.appearance);
  api.on('state', (snap: Snapshot) => { trSnap = snap; applyAppearance(snap.settings.appearance); trUpdateHeader(); trApplyStyle(); });
  api.on('tree:changed', () => trLoad(false));

  $('#btnClose').onclick = () => api.invoke('window:hideTree');
  $('#btnFit').onclick = () => trFit();
  $('#btnList').onclick = () => $('#list').classList.toggle('hidden');
  $('#specAuto').onclick = () => api.invoke('settings:patch', { pinnedTreeSpec: null });
  $('#specPrev').onclick = () => trStep(-1);
  $('#specNext').onclick = () => trStep(1);
  trSetupPanZoom();
  trSetupGrip();
  await trLoad(true);
}

function trStep(delta: number) {
  if (!trData) return;
  const n = trData.specTitles.length;
  api.invoke('settings:patch', { pinnedTreeSpec: (trData.specIndex + delta + n) % n });
}

async function trLoad(fit: boolean) {
  const data = await api.invoke<TreePayload | null>('tree:get');
  const viewport = $('#viewport');
  if (!data) {
    trData = null;
    viewport.innerHTML = '<div class="empty">导入一个带天赋树的 build，就能在这里看到。</div>';
    trSvg = null; trSvgLoaded = false;
    trUpdateHeader();
    return;
  }
  const firstLoad = !trSvgLoaded || !trData || trData.svg.length !== data.svg.length;
  trData = data;
  if (firstLoad) {
    // The SVG comes from the app's own bundled tree data, not from the web.
    viewport.innerHTML = data.svg;
    trSvg = viewport.querySelector('svg');
    if (trSvg) { trSvg.id = 'tree'; trSvg.removeAttribute('width'); trSvg.removeAttribute('height'); trSvg.setAttribute('preserveAspectRatio', 'xMidYMid meet'); }
    trSvgLoaded = true;
    fit = true;
  }
  trApplyStyle();
  trUpdateHeader();
  trRenderList();
  if (fit) trFit();
}

function trUpdateHeader() {
  const pinned = trSnap?.settings.pinnedTreeSpec;
  $('#specAuto').classList.toggle('on', pinned === null || pinned === undefined);
  $('#specTitle').textContent = trData ? `${trData.specTitles[trData.specIndex]} (${trData.specIndex + 1}/${trData.specTitles.length})` : '天赋树';
}

function trApplyStyle() {
  const a = trSnap.settings.appearance;
  const style = $('#treeStyle');
  if (!trData) { style.textContent = ''; return; }
  const sel = (ids: string[], prefix: string) => ids.map((id) => `#tree #${prefix}${CSS.escape(id)}`).join(',');
  const kept = trData.activeNodes.length ? `${sel(trData.activeNodes, 'n')} { fill: ${a.accentColor}; }` : '';
  const added = trData.addedNodes.length ? `${sel(trData.addedNodes, 'n')} { fill: ${a.currentColor}; }` : '';
  const keptC = trData.activeConnections.length ? `${trData.activeConnections.map((id) => `#tree #${CSS.escape(id)}`).join(',')} { stroke: ${a.accentColor}; stroke-width: 35; }` : '';
  const addedC = trData.addedConnections.length ? `${trData.addedConnections.map((id) => `#tree #${CSS.escape(id)}`).join(',')} { stroke: ${a.currentColor}; stroke-width: 35; }` : '';
  const asc = trData.ascendancyKey ? `#tree .ascendancy.${CSS.escape(trData.ascendancyKey)} { opacity: 1; }` : '';
  style.textContent = `
    #tree .nodes circle { fill: #4a4a55; stroke: none; }
    #tree .nodes .mastery { fill: #2f3440; }
    #tree .connections * { fill: none; stroke: #33333c; stroke-width: 20; }
    #tree .border { fill: none; stroke: #33333c; stroke-width: 20; }
    #tree .ascendancy { opacity: 0.2; }
    ${asc}
    ${keptC}
    ${addedC}
    ${kept}
    ${added}
  `;
}

function trRenderList() {
  const list = $('#list');
  if (!trData || !trData.highlights.length) { list.innerHTML = '<div class="empty">这个天赋树里没有 Notable。</div>'; return; }
  list.innerHTML = trData.highlights.map((h) => `
    <div class="node ${h.isNew ? 'new' : ''}"><b>${esc(h.name)}</b><span class="kind">${h.isNew ? '新 · ' : ''}${esc(h.kind)}</span>
      <div class="stats">${h.stats.map(esc).join('<br>')}</div></div>`).join('');
}

function trSetView(v: { x: number; y: number; w: number; h: number }) {
  trView = v;
  trSvg?.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`);
}

/** Zoom to the allocated nodes (with some margin), keeping the window's aspect ratio. */
function trFit() {
  if (!trSvg || !trData) return;
  const ids = [...trData.activeNodes, ...trData.addedNodes];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const id of ids) {
    const c = trSvg.querySelector<SVGCircleElement>(`#n${CSS.escape(id)}`);
    if (!c) continue;
    const x = parseFloat(c.getAttribute('cx') || '0');
    const y = parseFloat(c.getAttribute('cy') || '0');
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  if (!isFinite(minX)) { trSetView({ ...trData.viewBox }); return; }
  const pad = 900;
  let w = maxX - minX + pad * 2, h = maxY - minY + pad * 2;
  const vp = $('#viewport').getBoundingClientRect();
  const aspect = vp.width / Math.max(1, vp.height);
  if (w / h > aspect) h = w / aspect; else w = h * aspect;
  trSetView({ x: (minX + maxX) / 2 - w / 2, y: (minY + maxY) / 2 - h / 2, w, h });
}

function trSetupPanZoom() {
  const vp = $('#viewport');
  vp.addEventListener('wheel', (e) => {
    if (!trSvg) return;
    e.preventDefault();
    const rect = vp.getBoundingClientRect();
    const fx = (e.clientX - rect.left) / rect.width;
    const fy = (e.clientY - rect.top) / rect.height;
    const factor = e.deltaY > 0 ? 1.15 : 1 / 1.15;
    const w = Math.min(80000, Math.max(800, trView.w * factor));
    const h = w * (trView.h / trView.w);
    trSetView({ x: trView.x + (trView.w - w) * fx, y: trView.y + (trView.h - h) * fy, w, h });
  }, { passive: false });

  let panning = false, sx = 0, sy = 0, start = trView;
  vp.addEventListener('pointerdown', (e) => {
    if (!trSvg) return;
    panning = true; sx = e.clientX; sy = e.clientY; start = { ...trView };
    vp.setPointerCapture(e.pointerId); vp.classList.add('panning');
  });
  vp.addEventListener('pointermove', (e) => {
    if (!panning) return;
    const rect = vp.getBoundingClientRect();
    trSetView({ ...start, x: start.x - ((e.clientX - sx) / rect.width) * start.w, y: start.y - ((e.clientY - sy) / rect.height) * start.h });
  });
  const stop = () => { panning = false; vp.classList.remove('panning'); };
  vp.addEventListener('pointerup', stop);
  vp.addEventListener('pointercancel', stop);
}

function trSetupGrip() {
  const grip = $('#grip');
  let sx = 0, sy = 0, sw = 0, sh = 0, active = false;
  grip.addEventListener('pointerdown', (e) => { active = true; sx = e.screenX; sy = e.screenY; sw = window.innerWidth; sh = window.innerHeight; grip.setPointerCapture(e.pointerId); });
  grip.addEventListener('pointermove', (e) => { if (active) api.invoke('window:setTreeSize', sw + e.screenX - sx, sh + e.screenY - sy); });
  grip.addEventListener('pointerup', () => { active = false; });
  window.addEventListener('resize', () => { if (trSvg) trSetView(trView); });
}

trInit();
