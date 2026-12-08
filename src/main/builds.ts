import { randomUUID } from 'crypto';
import { parsePobCode } from '../shared/pob/parser';
import { detectPoe2TreeVersion } from '../shared/pob/treeLoader';
import { fetchMaxrollBuild, } from '../shared/maxroll/parser';
import { convertMaxrollToPobBuild } from '../shared/maxroll/converter';
import { fetchMobalyticsBuild } from '../shared/mobalytics/parser';
import { convertMobalyticsToPobBuild } from '../shared/mobalytics/converter';
import type { GemSocketGroup, TreeSpec } from '../shared/pob/types';
import type { BuildSource, LiteBuild, LiteGemGroup, LiteNote, LiteSkillSet, LiteTreeSpec } from './types';

/** Works out what the user pasted: a site URL, a pobb.in / poe.ninja link, or a raw PoB code. */
export function detectSource(input: string): BuildSource {
  const s = input.trim();
  if (/maxroll\.gg\/poe2\//i.test(s)) return 'maxroll';
  if (/mobalytics\.gg\/poe-2\//i.test(s)) return 'mobalytics';
  return 'pob';
}

function toGroups(groups: GemSocketGroup[] | undefined): LiteGemGroup[] {
  return (groups || [])
    .map((g) => ({
      label: g.label || g.slot || '',
      gems: (g.gems || [])
        .filter((gem) => gem.nameSpec)
        .map((gem) => ({
          name: gem.nameSpec,
          support: gem.supportGem ?? /support/i.test(gem.skillId || ''),
          level: gem.level || undefined,
        })),
    }))
    .filter((g) => g.gems.length > 0);
}

function toSkillSets(skillSets: { title: string; socketGroups: GemSocketGroup[] }[] | undefined, fallback: GemSocketGroup[] | undefined): LiteSkillSet[] {
  const sets = (skillSets || []).map((s, i) => ({ title: s.title || `Set ${i + 1}`, groups: toGroups(s.socketGroups) })).filter((s) => s.groups.length > 0);
  if (sets.length > 0) return sets;
  const groups = toGroups(fallback);
  return groups.length ? [{ title: 'Skills', groups }] : [];
}

function toTreeSpecs(specs: TreeSpec[] | undefined): LiteTreeSpec[] {
  return (specs || [])
    .map((spec, i) => {
      const fromUrl = spec.parsedUrl?.nodes?.map((n) => parseInt(String(n), 10)) || [];
      const nodes = (fromUrl.length ? fromUrl : spec.allocatedNodes || []).filter((n) => Number.isFinite(n));
      return { title: spec.title || `Tree ${i + 1}`, nodes };
    })
    .filter((t) => t.nodes.length > 0);
}

function toNotes(notesSections: { title: string; content: string }[] | undefined, notes: string | undefined): LiteNote[] {
  if (notesSections && notesSections.length) return notesSections.filter((n) => n.content?.trim());
  // Site converters put a placeholder in `notes` when there are sections; ignore that.
  if (notes && notes.trim() && !/sections available|No notes available/.test(notes)) return [{ title: 'Notes', content: notes }];
  return [];
}

export async function importBuild(input: string): Promise<LiteBuild> {
  const source = detectSource(input);
  const origin = source === 'pob' && !/^https?:/i.test(input.trim()) ? 'PoB code' : input.trim();

  if (source === 'pob') {
    const parsed = await parsePobCode(input.trim(), 'poe2');
    if (!parsed) throw new Error('这看起来不是有效的 PoB 代码，也不是 pobb.in / poe.ninja 链接。');
    const treeSpecs = toTreeSpecs(parsed.treeSpecs);
    const firstUrlVersion = parsed.treeSpecs.find((t) => t.parsedUrl)?.parsedUrl?.version;
    const version = detectPoe2TreeVersion(treeSpecs[0]?.nodes || [], 'pob', firstUrlVersion).version;
    return {
      id: randomUUID(),
      name: [parsed.ascendancyName || parsed.className, parsed.characterName].filter(Boolean).join(' · ') || 'PoB build',
      source, origin,
      className: parsed.className, ascendancy: parsed.ascendancyName,
      importedAt: Date.now(),
      skillSets: toSkillSets(parsed.skillSets, parsed.gems),
      treeSpecs, treeVersion: version,
      notes: toNotes(parsed.notesSections, parsed.notes),
    };
  }

  const stored = source === 'maxroll'
    ? await convertMaxrollToPobBuild(await fetchMaxrollBuild(input))
    : convertMobalyticsToPobBuild(await fetchMobalyticsBuild(input));

  return {
    id: randomUUID(),
    name: stored.characterName || `${stored.ascendancyName || stored.className} (${source})`,
    source, origin,
    className: stored.className, ascendancy: stored.ascendancyName,
    importedAt: Date.now(),
    skillSets: toSkillSets(stored.skillSets, stored.socketGroups),
    treeSpecs: toTreeSpecs(stored.treeSpecs),
    treeVersion: 'v4.4',
    notes: toNotes(stored.notesSections, stored.notes),
  };
}

/**
 * Picks the gem/tree set that fits where you are. Titles from guides look like
 * "Act 1", "Act 2-3", "Level 1-12", "Lvl 30", "Early game", "Endgame".
 * Returns the best index, or 0 when nothing matches.
 */
export function pickSetForProgress(titles: string[], actNumber: number, level: number): number {
  let best = -1;
  let bestScore = -Infinity;
  titles.forEach((raw, i) => {
    const t = raw.toLowerCase();
    let score = -Infinity;
    const act = t.match(/act\s*(\d+)(?:\s*[-–to]+\s*(\d+))?/);
    const lvl = t.match(/(?:level|lvl|lv)\s*(\d+)(?:\s*[-–to]+\s*(\d+))?/);
    const interlude = /interlude/.test(t);
    if (lvl) {
      const lo = parseInt(lvl[1], 10);
      const hi = lvl[2] ? parseInt(lvl[2], 10) : lo;
      if (level >= lo && level <= hi) score = 100;
      else if (level >= lo) score = 50 - (level - lo) / 100; // latest set already reached
    } else if (act) {
      const lo = parseInt(act[1], 10);
      const hi = act[2] ? parseInt(act[2], 10) : lo;
      if (actNumber >= lo && actNumber <= hi) score = 100;
      else if (actNumber > hi) score = 50 + hi / 100;
    } else if (interlude) {
      score = actNumber >= 5 ? 90 : -Infinity;
    } else if (/early|start|campaign|leveling|levelling/.test(t)) {
      score = actNumber <= 2 ? 80 : 10;
    } else if (/end\s*game|map|late/.test(t)) {
      score = -10;
    }
    if (score > bestScore) { bestScore = score; best = i; }
  });
  return best < 0 || bestScore === -Infinity ? 0 : best;
}
