import * as fs from 'fs';
import { activeGuide, builtInGuide, campaignGroup, lookupZone, setActiveGuide, validateGuide, GuideFile, ZoneInfo } from './guide';

const XILEHUD_RAW = 'https://raw-githubusercontent-com.hhj520.top/XileHUD/poe_overlay/main/data/poe2/Leveling';

/** Keeps your own guide in %APPDATA%/poe2-leveling-overlay/guide.json. The built-in one is never changed. */
type Fetcher = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

export class GuideStore {
  /** fetcher: the app passes Electron's net.fetch (uses Windows proxy settings); tests pass a fake. */
  constructor(private readonly filePath: string, private readonly fetcher: Fetcher = fetch) {}

  /** Loads the saved custom guide, if there is a valid one. */
  load() {
    if (!fs.existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      setActiveGuide(validateGuide(raw, raw.source || 'My guide'));
      activeGuide().updatedAt = raw.updatedAt || Date.now();
    } catch (err) {
      console.error('[Guide] Saved guide is broken, using the built-in one:', err);
    }
  }

  save(guide: GuideFile) {
    setActiveGuide(guide);
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(guide, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  reset() {
    if (fs.existsSync(this.filePath)) fs.unlinkSync(this.filePath);
    setActiveGuide(builtInGuide());
  }

  /**
   * Replaces the route but keeps what's yours: recorded draft acts for content the new
   * guide doesn't cover yet, and zone names you added.
   */
  replaceKeepingMine(next: GuideFile) {
    const current = activeGuide();
    const coveredByNext = new Set(next.acts.flatMap((a) => a.steps.map((s) => campaignGroup(s.zoneId)?.key).filter(Boolean)));
    const keptDrafts = current.acts.filter((a) =>
      a.actName.includes('(recorded draft)') &&
      !a.steps.some((s) => coveredByNext.has(campaignGroup(s.zoneId)?.key || '')));

    const zones = new Map<string, ZoneInfo>(current.zones.map((z) => [z.id, z]));
    for (const z of next.zones) zones.set(z.id, z); // names from the new guide win

    this.save({ ...next, acts: [...next.acts, ...keptDrafts], zones: [...zones.values()] });
    return { keptDrafts: keptDrafts.length };
  }

  renameZone(code: string, name: string, act: number) {
    const g = activeGuide();
    const id = code.toLowerCase();
    const newName = name.trim().slice(0, 80);
    const zones = g.zones.filter((z) => z.id !== id);
    if (newName) zones.push({ id, name: newName, act });

    // Swap the old label for the new one in step text too ("Go to New zone g5_2" -> "Go to The Docks").
    const shown = newName || `New zone ${id}`;
    const oldLabels = [lookupZone(id)?.name, `New zone ${id}`].filter((l): l is string => !!l && l !== shown);
    const swap = (text?: string) => oldLabels.reduce((t, old) => t?.split(old).join(shown), text);
    const acts = g.acts.map((a) => ({
      ...a,
      steps: a.steps.map((s) => ({
        ...s,
        zone: s.zoneId.toLowerCase() === id ? shown : s.zone,
        description: swap(s.description) ?? s.description,
      })),
    }));
    this.save({ ...g, acts, zones, source: g.updatedAt ? g.source : '自带路线 + 我的修改', updatedAt: Date.now() });
  }

  /** Downloads XileHUD's latest PoE2 route and zone list from GitHub. */
  async downloadXileHud(): Promise<GuideFile> {
    const get = async (file: string) => {
      const res = await this.fetcher(`${XILEHUD_RAW}/${file}`, { headers: { 'User-Agent': 'poe2-leveling-overlay' } });
      if (!res.ok) throw new Error(`GitHub 返回 ${res.status}（${file}）`);
      return res.json();
    };
    const [leveling, zones] = await Promise.all([get('leveling-data-v2.json'), get('poe2-zone-registry.json')]);
    const updated = leveling?.metadata?.lastUpdated ? ` (updated ${leveling.metadata.lastUpdated})` : '';
    return validateGuide({ acts: leveling.acts, zonesByAct: zones.zonesByAct }, `XileHUD on GitHub${updated}`);
  }
}
