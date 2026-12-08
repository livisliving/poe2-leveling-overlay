import builtInLeveling from '../data/leveling-data-v2.json';
import builtInZones from '../data/poe2-zone-registry.json';

export interface GuideStep {
  id: string;
  type: string;
  zone: string;
  zoneId: string;
  nextZoneId?: string;
  description: string;
  hint?: string;
  reward?: string;
  optionalNote?: string;
  layoutTip?: string;
  /** Gem level this step equips; the overlay compares its level requirement with the character. */
  gemLevel?: number;
}
export interface GuideAct { actNumber: number; actName: string; steps: GuideStep[] }
export interface ZoneInfo { id: string; name: string; act: number }

/** A full guide: what's bundled with the app, or what the user imported/recorded. */
export interface GuideFile {
  source: string;            // "Built-in (XileHUD)", "XileHUD (GitHub)", "Imported: file.json", ...
  updatedAt: number;
  acts: GuideAct[];
  zones: ZoneInfo[];         // extra / renamed zones (merged over the built-in list)
}

export const STEP_TYPES: Record<string, { label: string; color: string }> = {
  ...(builtInLeveling as any).stepTypes,
  note: { icon: 'note', color: '#E0E0E0', label: '我的笔记' },
};

const BUILT_IN_ZONES: ZoneInfo[] = (builtInZones as any).zonesByAct.flatMap((a: any) =>
  a.zones.map((z: any) => ({ id: String(z.id).toLowerCase(), name: String(z.name), act: a.actNumber })));

export function builtInGuide(): GuideFile {
  return { source: '自带路线（暗影陷阱 · 1.0 · 中文）', updatedAt: 0, acts: (builtInLeveling as any).acts, zones: [] };
}

// ---------- the active guide ----------

let active: GuideFile = builtInGuide();
let zoneMap = new Map<string, ZoneInfo>();
let version = 0;

export let ACTS: GuideAct[] = active.acts;

export function setActiveGuide(guide: GuideFile) {
  active = guide;
  ACTS = guide.acts;
  zoneMap = new Map(BUILT_IN_ZONES.map((z) => [z.id, z]));
  for (const z of guide.zones) zoneMap.set(z.id.toLowerCase(), { ...z, id: z.id.toLowerCase() });
  version++;
}
setActiveGuide(active);

export function activeGuideInfo() {
  return { source: active.source, updatedAt: active.updatedAt, custom: active.updatedAt !== 0, version, actCount: ACTS.length };
}

export function activeGuide(): GuideFile {
  return active;
}

// ---------- validation for imported files ----------

const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.slice(0, max) : undefined);

/**
 * Accepts XileHUD's leveling-data format ({ acts: [...] }) or this app's own export
 * ({ acts, zones }) and returns a cleaned guide, or throws with a readable reason.
 */
export function validateGuide(raw: any, source: string): GuideFile {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.acts)) {
    throw new Error('这个文件不是路线文件（里面没有 "acts" 列表）。');
  }
  const seen = new Set<string>();
  const acts: GuideAct[] = raw.acts.map((a: any, ai: number) => {
    if (!a || !Array.isArray(a.steps)) throw new Error(`第 ${ai + 1} 章没有步骤。`);
    const steps: GuideStep[] = a.steps.map((s: any, si: number) => {
      const zoneId = str(s?.zoneId, 80);
      const description = str(s?.description);
      if (!zoneId || !description) throw new Error(`第 ${ai + 1} 章第 ${si + 1} 步缺少 "zoneId" 或 "description"（区域或说明）。`);
      let id = str(s.id, 120) || `a${ai + 1}-s${si + 1}`;
      while (seen.has(id)) id += '_';
      seen.add(id);
      return {
        id, zoneId, description,
        type: str(s.type, 40) || 'quest',
        zone: str(s.zone, 120) || zoneId,
        nextZoneId: str(s.nextZoneId, 80),
        hint: str(s.hint), reward: str(s.reward), optionalNote: str(s.optionalNote), layoutTip: str(s.layoutTip),
        gemLevel: Number.isInteger(s.gemLevel) && s.gemLevel >= 1 && s.gemLevel <= 20 ? s.gemLevel : undefined,
      };
    });
    return { actNumber: Number.isFinite(a.actNumber) ? a.actNumber : ai + 1, actName: str(a.actName, 120) || `Act ${ai + 1}`, steps };
  });
  if (!acts.length) throw new Error('这个路线文件里没有章节。');

  const zones: ZoneInfo[] = [];
  if (Array.isArray(raw.zones)) {
    for (const z of raw.zones) {
      const id = str(z?.id, 80); const name = str(z?.name, 120);
      if (id && name) zones.push({ id: id.toLowerCase(), name, act: Number.isFinite(z.act) ? z.act : 0 });
    }
  }
  // XileHUD's separate zone registry format: { zonesByAct: [{ actNumber, zones: [{id, name}] }] }
  if (Array.isArray(raw.zonesByAct)) {
    for (const a of raw.zonesByAct) for (const z of a?.zones || []) {
      const id = str(z?.id, 80); const name = str(z?.name, 120);
      if (id && name) zones.push({ id: id.toLowerCase(), name, act: Number(a.actNumber) || 0 });
    }
  }
  return { source, updatedAt: Date.now(), acts, zones };
}

// ---------- zones ----------

const SMALL_WORDS = new Set(['of', 'the', 'and', 'a', 'to', 'in']);
function titleCase(s: string) {
  return s.split(' ').map((w, i) => (i > 0 && SMALL_WORDS.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');
}

export function isIgnoredArea(areaCode: string) {
  return /^(hideout|map|sanctum|trial|labyrinth)/i.test(areaCode);
}

/**
 * Campaign zone codes look like "G3_12" (act 3) or "P2_town" (interlude 2).
 * Returns which act/interlude a code belongs to, or null for non-campaign areas.
 */
export function campaignGroup(areaCode: string): { key: string; kind: 'act' | 'interlude'; n: number } | null {
  const m = /^([gp])(\d+)_/i.exec(areaCode);
  if (!m) return null;
  const kind = m[1].toLowerCase() === 'g' ? 'act' : 'interlude';
  return { key: `${m[1].toLowerCase()}${m[2]}`, kind, n: parseInt(m[2], 10) };
}

/** Known zones get their proper name. Unknown campaign zones (e.g. new 1.0 acts) show their code. */
export function lookupZone(areaCode: string): ZoneInfo | null {
  const z = zoneMap.get(areaCode.toLowerCase());
  if (z) return { id: z.id, name: /[A-Z]/.test(z.name) ? z.name : titleCase(z.name), act: z.act };
  return null;
}

/** True for zones in the zone list shipped with the app (everything up to the current patch). */
const BUILT_IN_IDS = new Set(BUILT_IN_ZONES.map((z) => z.id));
export function isBuiltInZone(areaCode: string) {
  return BUILT_IN_IDS.has(areaCode.toLowerCase());
}

// ---------- progress ----------

const same = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export interface GuideState { currentAct: number; completed: Set<string> }

/**
 * Called when Client.txt reports a new zone. Mirrors XileHUD's default ("hybrid") rule:
 * if the zone is where the next navigation step leads, tick off every step in the zone you left.
 * With catchUp on, it also looks further ahead so running past a zone doesn't stall the guide.
 * Returns true when something changed.
 */
export function applyZoneEntered(state: GuideState, zoneId: string, catchUp: boolean): boolean {
  const act = ACTS[state.currentAct];
  if (!act) return false;

  // Moving into the first zone of the next act after finishing this one.
  if (actFinished(act.steps, state.completed)) {
    const next = ACTS[state.currentAct + 1];
    if (next && next.steps.some((s) => same(s.zoneId, zoneId))) {
      state.currentAct++;
      return true;
    }
    return false;
  }

  const steps = act.steps;
  const first = steps.findIndex((s) => !state.completed.has(s.id));

  // Look at the next open navigation step (or the next 6 with catch-up on)
  // and find the one that leads to the zone we just entered.
  const maxNavSteps = catchUp ? 6 : 1;
  let target = -1;
  let navSeen = 0;
  for (let i = first; i < steps.length && navSeen < maxNavSteps; i++) {
    const s = steps[i];
    if (state.completed.has(s.id) || !s.nextZoneId) continue;
    navSeen++;
    if (same(s.nextZoneId, zoneId)) { target = i; break; }
  }
  if (target === -1) return false;

  // Gem steps that need a higher character level stay open: they wait in the "待装备" box
  // until you tick them yourself.
  for (let i = first; i <= target; i++) if (!isGemWait(steps[i])) state.completed.add(steps[i].id);

  if (actFinished(steps, state.completed)) {
    const next = ACTS[state.currentAct + 1];
    if (next && next.steps.some((s) => same(s.zoneId, zoneId))) state.currentAct++;
  }
  return true;
}

/** A gem step whose gem needs a higher character level than 1: only ticked by hand. */
export function isGemWait(s: GuideStep): boolean {
  return (s.gemLevel || 0) > 1;
}

/** Every step done, apart from gem steps still waiting for a level. */
function actFinished(steps: GuideStep[], done: Set<string>): boolean {
  return steps.every((s) => done.has(s.id) || isGemWait(s));
}

/** Steps that hold you at your place in the route (optional ones and level-gated gems don't). */
export function isRequiredStep(s: GuideStep): boolean {
  return s.type !== 'optional' && !((s.gemLevel || 0) > 1);
}

/**
 * Where you are in an act: the first required step not done yet AFTER the last step you ticked.
 * Steps you skipped earlier stay open in their zone but don't pull you back. Falls back to the
 * first open required step when nothing later is left. -1 = the act is done.
 */
export function currentStepIndex(steps: GuideStep[], done: Set<string>): number {
  let last = -1;
  steps.forEach((s, i) => { if (done.has(s.id)) last = i; });
  const open = (s: GuideStep) => !done.has(s.id) && isRequiredStep(s);
  const after = steps.findIndex((s, i) => i > last && open(s));
  return after !== -1 ? after : steps.findIndex(open);
}

/** Hotkey: tick the current step. */
export function completeNext(state: GuideState): boolean {
  const act = ACTS[state.currentAct];
  if (!act) return false;
  const i = currentStepIndex(act.steps, state.completed);
  const step = i === -1 ? undefined : act.steps[i];
  if (!step) {
    if (state.currentAct < ACTS.length - 1) { state.currentAct++; return true; }
    return false;
  }
  state.completed.add(step.id);
  return true;
}

/** Hotkey: untick the last completed step. */
export function undoLast(state: GuideState): boolean {
  const act = ACTS[state.currentAct];
  if (!act) return false;
  for (let i = act.steps.length - 1; i >= 0; i--) {
    if (state.completed.has(act.steps[i].id)) { state.completed.delete(act.steps[i].id); return true; }
  }
  if (state.currentAct > 0) { state.currentAct--; return true; }
  return false;
}
