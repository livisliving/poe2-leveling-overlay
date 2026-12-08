// Shared helpers for all pages. Compiled as a plain script (no modules), so names are global.

interface Appearance {
  preset: string; fontFamily: string; fontSize: number; lineHeight: number;
  textColor: string; mutedColor: string; accentColor: string; currentColor: string;
  bgColor: string; bgOpacity: number; windowOpacity: number;
  textOutline: boolean; boldText: boolean; compact: boolean; typeRingColors: boolean; cornerRadius: number;
}
interface GuideStep { id: string; type: string; zone: string; zoneId: string; nextZoneId?: string; description: string; hint?: string; reward?: string; optionalNote?: string; layoutTip?: string; gemLevel?: number }
/** Character level needed to use a skill gem of each gem level (index = gem level), same for every skill gem. */
const GEM_REQ_LEVEL = [0, 1, 3, 6, 10, 14, 18, 22, 26, 31, 36, 41, 46, 52, 58, 64, 66, 72, 78, 84, 90];

interface GuideAct { actNumber: number; actName: string; steps: GuideStep[] }
interface LiteGem { name: string; support: boolean; level?: number }
interface LiteBuild {
  id: string; name: string; source: string; origin: string; className: string; ascendancy: string; importedAt: number;
  skillSets: { title: string; groups: { label: string; gems: LiteGem[] }[] }[];
  treeSpecs: { title: string; nodes: number[] }[];
  treeVersion: string;
  notes: { title: string; content: string }[];
}
interface QuestAct { title: string; summary: string; steps: { id: string; text: string; notes?: string[]; tags?: string[] }[] }
interface CharacterProfile {
  id: string; name: string; className: string; level: number; currentAct: number;
  completed: string[]; questsChecked: string[]; activeBuildId: string | null; updatedAt: number; seenOnly?: boolean;
}
interface AppSettings {
  clientTxtPath: string; appearance: Appearance;
  hotkeys: Record<string, string>;
  guide: { currentAct: number; completed: string[]; autoAdvance: boolean; catchUp: boolean; showHints: boolean; showOptional: boolean; showCompleted: boolean; upcomingCount: number; record: boolean };
  builds: LiteBuild[]; activeBuildId: string | null; pinnedSkillSet: number | null; pinnedTreeSpec: number | null;
  questsChecked: string[]; character: { name: string; className: string; level: number };
  lastZone: { id: string; name: string; act: number } | null;
  characters: CharacterProfile[]; activeCharacterId: string | null;
  overlayTab: 'guide' | 'gems' | 'notes' | 'rewards';
  overlayBounds: { x: number; y: number; width: number; height: number } | null;
}
interface Snapshot {
  settings: AppSettings; activeBuild: LiteBuild | null; auto: { skillSet: number; treeSpec: number };
  status: { clientTxt: { ok: boolean; message: string }; clickThrough: boolean; hotkeyErrors: string[] };
  update: { state: string; message: string; current: string; version?: string; percent?: number } | null;
  guide: { source: string; updatedAt: number; custom: boolean; version: number; actCount: number };
}
interface StaticData { acts: GuideAct[]; stepTypes: Record<string, { label: string; color: string }>; quests: { acts: QuestAct[] }; presets: Record<string, Omit<Appearance, 'preset'>> }

declare const api: {
  invoke<T = any>(channel: string, ...args: unknown[]): Promise<T>;
  on(channel: string, listener: (payload: any) => void): void;
};

function $(sel: string, root: ParentNode = document): HTMLElement {
  const el = root.querySelector(sel);
  if (!el) throw new Error(`Missing element ${sel}`);
  return el as HTMLElement;
}

function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function hexToRgba(hex: string, alphaPercent: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = m ? parseInt(m[1], 16) : 0x101014;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${Math.max(0, Math.min(100, alphaPercent)) / 100})`;
}

/** Turns appearance settings into CSS variables on <body>. */
function applyAppearance(a: Appearance, target: HTMLElement = document.body) {
  const st = target.style;
  st.setProperty('--font', `"${a.fontFamily}", "Segoe UI", sans-serif`);
  st.setProperty('--fs', `${a.fontSize}px`);
  st.setProperty('--lh', String(a.lineHeight));
  st.setProperty('--text', a.textColor);
  st.setProperty('--muted', a.mutedColor);
  st.setProperty('--accent', a.accentColor);
  st.setProperty('--current', a.currentColor);
  st.setProperty('--bg', hexToRgba(a.bgColor, a.bgOpacity));
  st.setProperty('--bg-solid', a.bgColor);
  st.setProperty('--radius', `${a.cornerRadius}px`);
  st.setProperty('--weight', a.boldText ? '600' : '400');
  st.setProperty('--outline', a.textOutline
    ? '0 0 2px #000, 0 0 2px #000, 1px 1px 1px #000, -1px -1px 1px #000'
    : 'none');
  target.style.opacity = String(Math.max(20, a.windowOpacity) / 100);
  target.classList.toggle('compact', a.compact);
  target.classList.toggle('no-type-colors', !a.typeRingColors);
}

/**
 * Small, safe markdown renderer for build notes: everything is escaped first,
 * then only headings, bold, italics, lists and links are turned back into HTML.
 */
function renderNotes(raw: string): string {
  let text = String(raw || '')
    .replace(/\^x[0-9a-fA-F]{6}|\^\d/g, '')             // PoB colour codes
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '');                            // drop any other HTML from sites
  text = esc(text);
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let inList = false;
  const inline = (s: string) => s
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<span class="link" title="$2">$1</span>');
  for (const line of lines) {
    const t = line.trim();
    const li = /^([-*•✓✗]|\d+\.)\s+(.*)$/.exec(t);
    if (li) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${inline(li[2])}</li>`);
      continue;
    }
    if (inList) { out.push('</ul>'); inList = false; }
    if (!t) continue;
    if (t === '---') { out.push('<hr>'); continue; }
    const h = /^(#{1,4})\s+(.*)$/.exec(t);
    if (h) out.push(`<h${Math.min(4, h[1].length + 1)}>${inline(h[2])}</h${Math.min(4, h[1].length + 1)}>`);
    else out.push(`<p>${inline(t)}</p>`);
  }
  if (inList) out.push('</ul>');
  return out.join('\n');
}

/** "第 1 章：Grelwood" for normal acts; names that already say Act/Interlude are shown as they are. */
function actLabel(act: GuideAct): string {
  return act.actNumber <= 4 && !/^(act|interlude)\b/i.test(act.actName) ? `第 ${act.actNumber} 章：${act.actName}` : act.actName;
}

/** Display name for a character; new ones are unnamed until their first level-up. */
function charName(c: { name: string }) {
  return c.name || '新角色';
}
