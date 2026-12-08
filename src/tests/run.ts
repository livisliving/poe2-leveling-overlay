// Quick self-checks: `npm test`. Exits with code 1 if anything fails.
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { parseLogLine, ClientLogWatcher, LogEvent } from '../main/clientLog';
import { ACTS, MISCLICK_WINDOW_MS, applyZoneEntered, builtInGuide, campaignGroup, completeNext, currentStepIndex, lookupZone, setActiveGuide, undoLast, validateGuide, GuideState } from '../main/guide';
import { Recorder, draftActsFromRecordings } from '../main/recorder';
import { GuideStore } from '../main/guideStore';
import { createCharacter, deleteCharacter, onLevelUp, onNamedInLog, onNewCharacterStart, startWithoutCharacter, switchTo } from '../main/characters';
import { importBuild, pickSetForProgress, detectSource } from '../main/builds';
import { buildTreePayload } from '../main/tree';
import { mergeDefaults, defaultSettings } from '../main/store';
import { nodeLookupPoe2v44 } from '../shared/pob/treeLoader';

const results: { name: string; ok: boolean; err?: unknown }[] = [];
async function test(name: string, fn: () => void | Promise<void>) {
  try { await fn(); results.push({ name, ok: true }); } catch (err) { results.push({ name, ok: false, err }); }
}

async function main() {
  await test('parses zone lines', () => {
    const ev = parseLogLine('2025/10/30 02:00:50 30813843 1186a003 [DEBUG Client 3488] Generating level 12 area "G1_4" with seed 2987920182');
    assert.deepStrictEqual({ ...ev, time: undefined }, { kind: 'zone', areaLevel: 12, areaCode: 'G1_4', time: undefined });
    assert.strictEqual(new Date(ev!.time!).getHours(), 2);
  });

  await test('parses level-up lines', () => {
    const ev = parseLogLine('2025/10/30 02:10:11 31381234 cff945b9 [INFO Client 3488] : Gabor (Mercenary) is now level 5');
    assert.deepStrictEqual({ ...ev, time: undefined }, { kind: 'level', name: 'Gabor', className: 'Mercenary', level: 5, time: undefined });
  });

  await test('ignores chat channels and system messages', () => {
    assert.strictEqual(parseLogLine('[INFO Client 1] #Trade: someone: hello'), null);
    assert.strictEqual(parseLogLine('[INFO Client 1] @From Bob: hi'), null);
    assert.strictEqual(parseLogLine('[INFO Client 1] : AFK mode is now ON.'), null);
  });

  await test('parses deaths and NPC lines', () => {
    assert.strictEqual(parseLogLine('2025/10/30 02:12:40 1 a [INFO Client 3488] : Gabor has been slain.')?.kind, 'death');
    const talk = parseLogLine('2025/10/30 02:13:02 1 a [INFO Client 3488] Una: The Hooded One is waiting.');
    assert.deepStrictEqual(talk && talk.kind === 'dialogue' ? [talk.speaker, talk.text] : null, ['Una', 'The Hooded One is waiting.']);
  });

  await test('zone lookup is case-insensitive', () => {
    assert.strictEqual(lookupZone('G1_TOWN')?.name, 'Clearfell Encampment');
    assert.strictEqual(lookupZone('HideoutFelled'), null);
  });

  await test('guide advances through the start of act 1', () => {
    const st = { currentAct: 0, completed: new Set<string>() };
    // Riverbank -> town: completes the riverbank steps
    assert.ok(applyZoneEntered(st, 'g1_town', false));
    const steps = ACTS[0].steps;
    const toTown = steps.findIndex((s) => s.nextZoneId === 'g1_town');
    assert.ok(steps.slice(0, toTown + 1).every((s) => st.completed.has(s.id)), 'riverbank steps done');
    assert.ok(!st.completed.has(steps[toTown + 1].id), 'town step should still be open');
    // Re-entering town changes nothing
    assert.ok(!applyZoneEntered(st, 'g1_town', false));
    // Town -> Clearfell: completes town steps
    assert.ok(applyZoneEntered(st, 'g1_2', false));
    assert.ok(st.completed.has(steps[toTown + 1].id));
  });

  await test('gem steps keep their gem level through validation', () => {
    const g = validateGuide({ acts: [{ steps: [
      { id: 'a', zoneId: 'g1_1', description: 'cut a gem', gemLevel: 3 },
      { id: 'b', zoneId: 'g1_1', description: 'bad level', gemLevel: 99 },
    ] }] }, 'test');
    assert.strictEqual(g.acts[0].steps[0].gemLevel, 3);
    assert.strictEqual(g.acts[0].steps[1].gemLevel, undefined);
    const builtIn = builtInGuide().acts[0].steps.find((s) => s.id === 'shadow_a1_concussive');
    assert.strictEqual(builtIn?.gemLevel, 3, 'Concussive Trap needs a level 3 gem');
  });

  await test('catch-up handles skipping a zone', () => {
    const strict = { currentAct: 0, completed: new Set<string>() };
    const loose = { currentAct: 0, completed: new Set<string>() };
    // Jump straight from Riverbank to Clearfell (skipping the town)
    assert.ok(!applyZoneEntered(strict, 'g1_2', false));
    assert.ok(applyZoneEntered(loose, 'g1_2', true));
    const toClearfell = ACTS[0].steps.findIndex((s) => s.nextZoneId === 'g1_2');
    assert.ok(loose.completed.has(ACTS[0].steps[toClearfell].id));
  });

  await test('hotkey next / undo', () => {
    const st = { currentAct: 0, completed: new Set<string>() };
    completeNext(st); completeNext(st);
    assert.strictEqual(st.completed.size, 2);
    undoLast(st);
    assert.strictEqual(st.completed.size, 1);
    assert.ok(st.completed.has(ACTS[0].steps[0].id));
  });

  await test('ticking a later step does not pull you back to a skipped one', () => {
    const steps = ACTS[0].steps;
    const later = steps.findIndex((s) => s.zoneId === 'g1_2' && s.type !== 'optional');
    const done = new Set([steps[later].id]); // everything before it left open
    const cur = currentStepIndex(steps, done);
    assert.ok(cur > later, 'current step is after the one you ticked');
    const st = { currentAct: 0, completed: new Set(done) };
    completeNext(st);
    assert.ok(st.completed.has(steps[cur].id), 'hotkey ticks that same step');
    assert.ok(!st.completed.has(steps[0].id), 'skipped steps stay open');
  });

  await test('leaving a zone leaves gem steps that need a level open', () => {
    const steps = ACTS[0].steps;
    const gem = steps.findIndex((s) => (s.gemLevel || 0) > 1);
    assert.ok(gem !== -1, 'route has a level-gated gem step');
    const nav = steps.findIndex((s, i) => i > gem && !!s.nextZoneId);
    const st = { currentAct: 0, completed: new Set(steps.slice(0, gem).map((s) => s.id)) };
    assert.ok(applyZoneEntered(st, steps[nav].nextZoneId!, true));
    assert.ok(!st.completed.has(steps[gem].id), 'gem step still open');
    assert.ok(st.completed.has(steps[nav].id), 'the zone change still ticked the route');
  });

  await test('an open gem step does not stop the move to the next act', () => {
    const st = { currentAct: 0, completed: new Set(ACTS[0].steps.filter((s) => !((s.gemLevel || 0) > 1)).map((s) => s.id)) };
    assert.ok(applyZoneEntered(st, ACTS[1].steps[0].zoneId, true));
    assert.strictEqual(st.currentAct, 1);
  });

  await test('moves to the next act after finishing one', () => {
    const st = { currentAct: 0, completed: new Set(ACTS[0].steps.map((s) => s.id)) };
    const firstZoneAct2 = ACTS[1].steps[0].zoneId;
    assert.ok(applyZoneEntered(st, firstZoneAct2, true));
    assert.strictEqual(st.currentAct, 1);
  });

  await test('a town trip does not catch up to a later "back to town" step', () => {
    // Cemetery -> Hunting Grounds, then portal to town for the waypoint before Freythorn.
    const steps = ACTS[0].steps;
    const intoHunting = steps.findIndex((s) => s.nextZoneId === 'g1_11');
    const freythornHome = steps.findIndex((s, i) => i > intoHunting && s.zoneId === 'g1_12' && s.nextZoneId === 'g1_town');
    assert.ok(intoHunting !== -1 && freythornHome !== -1, 'route has the Hunting Grounds / Freythorn part');
    const st: GuideState = { currentAct: 0, completed: new Set(steps.slice(0, intoHunting).map((s) => s.id)) };
    assert.ok(applyZoneEntered(st, 'g1_11', true, 'g1_7', 0), 'entering Hunting Grounds ticks the cemetery');
    const done = st.completed.size;
    assert.ok(!applyZoneEntered(st, 'g1_town', true, 'g1_11', 10_000), 'town visit changes nothing');
    assert.strictEqual(st.completed.size, done);
    assert.ok(!st.completed.has(steps[freythornHome].id), 'Freythorn is still ahead');
    // Back out, through Freythorn, and home for real: the town step is the next one then.
    applyZoneEntered(st, 'g1_11', true, 'g1_town', 20_000);
    assert.ok(applyZoneEntered(st, 'g1_12', true, 'g1_11', 30_000));
    assert.ok(applyZoneEntered(st, 'g1_town', true, 'g1_12', 40_000));
    assert.ok(st.completed.has(steps[freythornHome].id), 'the real trip home is ticked');
  });

  await test('Ogham Village: waypoint, portal home, waypoint back keeps the progress', () => {
    const steps = ACTS[0].steps;
    const toVillage = steps.findIndex((s) => s.zoneId === 'g1_13_1' && s.nextZoneId === 'g1_13_2');
    const st: GuideState = { currentAct: 0, completed: new Set(steps.slice(0, toVillage).map((s) => s.id)) };
    applyZoneEntered(st, 'g1_13_2', true, 'g1_13_1', 0);
    assert.ok(applyZoneEntered(st, 'g1_town', true, 'g1_13_2', 6_000), 'portal home ticks the village waypoint');
    const home = steps.findIndex((s, i) => i > toVillage && s.zoneId === 'g1_13_2' && s.nextZoneId === 'g1_town');
    assert.ok(st.completed.has(steps[home].id));
    // 36 s later, back to the village by waypoint: the route's next move, not a misclick.
    applyZoneEntered(st, 'g1_13_2', true, 'g1_town', 42_000);
    assert.ok(st.completed.has(steps[home].id), 'village steps stay ticked');
    const back = steps.findIndex((s, i) => i > home && s.zoneId === 'g1_town' && s.nextZoneId === 'g1_13_2');
    assert.ok(st.completed.has(steps[back].id), 'the waypoint trip back is ticked');
  });

  await test('walking the whole route never unticks a step (quick zone changes)', () => {
    // Every navigation step of every act, 10 s apart: nothing may be taken back as a misclick.
    const st: GuideState = { currentAct: 0, completed: new Set<string>() };
    let here = ACTS[0].steps[0].zoneId;
    let t = 0;
    for (let a = 0; a < ACTS.length; a++) {
      for (const s of ACTS[a].steps) {
        if (!s.nextZoneId) continue;
        if (st.currentAct !== a) break; // moved on to the next act already
        t += 10_000;
        applyZoneEntered(st, s.nextZoneId, true, here, t);
        here = s.nextZoneId;
        const gemWait = (s.gemLevel || 0) > 1;
        assert.ok(gemWait || st.completed.has(s.id), `act ${a + 1}: "${s.id}" (${s.zoneId} -> ${s.nextZoneId}) got unticked or skipped`);
      }
    }
    assert.strictEqual(st.currentAct, ACTS.length - 1, 'reached the last act');
  });

  await test('walking straight back after a misclick unticks that zone change', () => {
    const st: GuideState = { currentAct: 0, completed: new Set<string>() };
    // Riverbank -> Clearfell by mistake (catch-up ticks several steps), then right back.
    assert.ok(applyZoneEntered(st, 'g1_2', true, 'g1_1', 1_000));
    assert.ok(st.completed.size > 0, 'the misclick ticked steps');
    assert.ok(applyZoneEntered(st, 'g1_1', true, 'g1_2', 1_000 + 20_000));
    assert.strictEqual(st.completed.size, 0, 'all of them are open again');
    assert.strictEqual(st.lastAuto, null);
    // Leaving for real afterwards ticks them again.
    assert.ok(applyZoneEntered(st, 'g1_2', true, 'g1_1', 1_000 + 60_000));
    assert.ok(st.completed.size > 0);
  });

  await test('going back to the old zone later does not untick anything', () => {
    const st: GuideState = { currentAct: 0, completed: new Set<string>() };
    assert.ok(applyZoneEntered(st, 'g1_town', true, 'g1_1', 0));
    const done = st.completed.size;
    applyZoneEntered(st, 'g1_1', true, 'g1_town', MISCLICK_WINDOW_MS + 1);
    assert.strictEqual(st.completed.size, done);
  });

  await test('undo takes back a whole zone change, then single steps', () => {
    const st: GuideState = { currentAct: 0, completed: new Set<string>() };
    assert.ok(applyZoneEntered(st, 'g1_2', true, 'g1_1', 0));
    assert.ok(st.completed.size > 1, 'the zone change ticked more than one step');
    assert.ok(undoLast(st));
    assert.strictEqual(st.completed.size, 0, 'one undo restores the whole batch');
    completeNext(st); completeNext(st);
    undoLast(st);
    assert.strictEqual(st.completed.size, 1, 'after manual ticks, undo goes back one step');
  });

  await test('a manual tick after a zone change makes undo skip the batch', () => {
    const st: GuideState = { currentAct: 0, completed: new Set<string>() };
    applyZoneEntered(st, 'g1_town', true, 'g1_1', 0);
    const afterZone = st.completed.size;
    completeNext(st);
    undoLast(st);
    assert.strictEqual(st.completed.size, afterZone, 'only the manual tick was undone');
    // and walking back no longer replays the old batch
    applyZoneEntered(st, 'g1_1', true, 'g1_town', 1_000);
    assert.strictEqual(st.completed.size, afterZone);
  });

  await test('walking back after a misclick into the next act returns to the old act', () => {
    const st: GuideState = { currentAct: 0, completed: new Set(ACTS[0].steps.map((s) => s.id)) };
    const firstZoneAct2 = ACTS[1].steps[0].zoneId;
    const lastZoneAct1 = ACTS[0].steps[ACTS[0].steps.length - 1].zoneId;
    assert.ok(applyZoneEntered(st, firstZoneAct2, true, lastZoneAct1, 0));
    assert.strictEqual(st.currentAct, 1);
    assert.ok(applyZoneEntered(st, lastZoneAct1, true, firstZoneAct2, 5_000));
    assert.strictEqual(st.currentAct, 0);
  });

  await test('picks gem set by act / level', () => {
    const titles = ['Act 1', 'Act 2-3', 'Act 4', 'Endgame'];
    assert.strictEqual(pickSetForProgress(titles, 1, 5), 0);
    assert.strictEqual(pickSetForProgress(titles, 3, 30), 1);
    assert.strictEqual(pickSetForProgress(titles, 4, 45), 2);
    assert.strictEqual(pickSetForProgress(['Level 1-12', 'Level 13-30', 'Level 31+'], 2, 20), 1);
    assert.strictEqual(pickSetForProgress(['Level 1-12', 'Level 13-30', 'Level 31'], 4, 50), 2);
    assert.strictEqual(pickSetForProgress(['Main', 'Swap'], 2, 20), 0);
  });

  await test('detects import source', () => {
    assert.strictEqual(detectSource('https://maxroll.gg/poe2/build-guides/x'), 'maxroll');
    assert.strictEqual(detectSource('https://mobalytics.gg/poe-2/builds/x'), 'mobalytics');
    assert.strictEqual(detectSource('eNrtWV1v2zYU'), 'pob');
  });

  await test('settings merge keeps new defaults', () => {
    const merged = mergeDefaults(defaultSettings(), { appearance: { fontSize: 20 }, unknownKey: 1 });
    assert.strictEqual(merged.appearance.fontSize, 20);
    assert.strictEqual(merged.appearance.textColor, defaultSettings().appearance.textColor);
    assert.ok(!('unknownKey' in merged));
  });

  // A small hand-made PoB export: two trees and two gem sets.
  const ids = Object.entries(nodeLookupPoe2v44).filter(([, n]) => n.k === 'Notable').slice(0, 4).map(([id]) => id);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
  <Build level="40" className="Mercenary" ascendClassName="Witchhunter" mainSocketGroup="1"/>
  <Tree activeSpec="1">
    <Spec title="Act 1" treeVersion="0_4" classId="2" ascendClassId="1" nodes="${ids.slice(0, 2).join(',')}"/>
    <Spec title="Act 2" treeVersion="0_4" classId="2" ascendClassId="1" nodes="${ids.join(',')}"/>
  </Tree>
  <Skills activeSkillSet="1">
    <SkillSet id="1" title="Act 1">
      <Skill slot="" enabled="true" label="Main"><Gem nameSpec="Explosive Grenade" level="3" quality="0" enabled="true" skillId="ExplosiveGrenadePlayer"/><Gem nameSpec="Rapid Shot" level="1" quality="0" enabled="true" skillId="SupportRapidShot"/></Skill>
    </SkillSet>
    <SkillSet id="2" title="Act 2">
      <Skill slot="" enabled="true"><Gem nameSpec="Gas Grenade" level="5" quality="0" enabled="true" skillId="GasGrenadePlayer"/></Skill>
    </SkillSet>
  </Skills>
  <Notes>Use **grenades**. ^xFF0000Red text</Notes>
</PathOfBuilding2>`;
  const code = zlib.deflateSync(Buffer.from(xml)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');

  let imported: Awaited<ReturnType<typeof importBuild>> | null = null;
  await test('imports a PoB code', async () => {
    imported = await importBuild(code);
    assert.strictEqual(imported.ascendancy, 'Witchhunter');
    assert.strictEqual(imported.skillSets.length, 2, 'two gem sets');
    assert.strictEqual(imported.skillSets[0].groups[0].gems[0].name, 'Explosive Grenade');
    assert.strictEqual(imported.treeSpecs.length, 2, 'two trees');
    assert.strictEqual(imported.treeSpecs[1].nodes.length, 4);
    assert.ok(imported.notes.length === 1 && imported.notes[0].content.includes('grenades'));
  });

  await test('tree payload marks new nodes', () => {
    assert.ok(imported, 'needs the PoB import');
    const payload = buildTreePayload(imported!, 1)!;
    assert.strictEqual(payload.addedNodes.length, 2);
    assert.strictEqual(payload.activeNodes.length, 2);
    assert.ok(payload.svg.startsWith('<svg'));
    assert.strictEqual(payload.highlights.filter((h) => h.isNew).length, 2);
  });

  await test('rejects junk input', async () => {
    await assert.rejects(() => importBuild('definitely not a build'));
  });

  await test('log watcher only reads new lines', async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'poe2log-')), 'Client.txt');
    fs.writeFileSync(file, '[DEBUG Client 1] Generating level 1 area "G1_1" with seed 1\n');
    const w = new ClientLogWatcher();
    const events: LogEvent[] = [];
    w.on('event', (e) => events.push(e));
    w.start(file);
    fs.appendFileSync(file, 'junk\n[DEBUG Client 1] Generating level 2 area "G1_TOWN" with seed 2\n[INFO Client 1] : Bob (Monk) is now');
    await new Promise((r) => setTimeout(r, 700));
    fs.appendFileSync(file, ' level 3\n');
    await new Promise((r) => setTimeout(r, 700));
    w.stop();
    assert.deepStrictEqual(events.map((e) => e.kind === 'zone' ? e.areaCode : e.kind === 'level' ? e.level : e.kind), ['G1_TOWN', 3]);
  });


  await test('validates imported guides', () => {
    assert.throws(() => validateGuide({ hello: 1 }, 'x'), /"acts" 列表/);
    assert.throws(() => validateGuide({ acts: [{ steps: [{ description: 'x' }] }] }, 'x'), /zoneId/);
    const g = validateGuide({
      acts: [{ actNumber: 5, actName: 'Act 5', steps: [{ zoneId: 'G5_1', description: 'Go', nextZoneId: 'G5_2' }, { id: 'dup', zoneId: 'G5_2', description: 'a' }, { id: 'dup', zoneId: 'G5_2', description: 'b' }] }],
      zonesByAct: [{ actNumber: 5, zones: [{ id: 'G5_1', name: 'the new place' }] }],
    }, 'test');
    assert.strictEqual(g.acts[0].steps.length, 3);
    assert.strictEqual(new Set(g.acts[0].steps.map((s) => s.id)).size, 3, 'ids made unique');
    assert.deepStrictEqual(g.zones, [{ id: 'g5_1', name: 'the new place', act: 5 }]);
  });

  await test('recognises campaign zone codes', () => {
    assert.deepStrictEqual(campaignGroup('G5_2'), { key: 'g5', kind: 'act', n: 5 });
    assert.deepStrictEqual(campaignGroup('P2_town'), { key: 'p2', kind: 'interlude', n: 2 });
    assert.strictEqual(campaignGroup('MapCrypt'), null);
  });

  await test('records a session and drafts new acts from it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2rec-'));
    const rec = new Recorder(dir);
    const zone = (code: string, t: number) => rec.record({ kind: 'zone', areaCode: code, areaLevel: 60, time: t });
    zone('G4_town', 1000);           // old content: covered by the guide
    zone('G5_1', 2000);              // new act 5
    rec.note('+2 passives from the boss');
    zone('G5_town', 3000);
    zone('G5_1', 4000);              // went back: not a new step
    zone('G5_2', 5000);
    zone('HideoutFelled', 6000);     // ignored
    rec.record({ kind: 'death', name: 'Gabor', time: 7000 });

    const list = rec.list();
    assert.strictEqual(list.length, 1);
    assert.deepStrictEqual(list[0].unknownZones.sort(), ['g5_1', 'g5_2', 'g5_town']);
    assert.strictEqual(list[0].deaths, 1);
    assert.strictEqual(list[0].notes, 1);

    const drafts = draftActsFromRecordings([rec.read(list[0].file)], ACTS, (c) => `Zone ${c}`);
    assert.strictEqual(drafts.length, 1, 'only act 5 is new');
    const steps = drafts[0].steps;
    assert.strictEqual(drafts[0].actName, 'Act 5 (recorded draft)');
    assert.deepStrictEqual(steps.map((s) => s.description), [
      'Arrive in Zone g5_1', '+2 passives from the boss', 'Go to Zone g5_town', 'Go to Zone g5_2',
    ]);
    assert.strictEqual(steps[3].zoneId, 'g5_1', 'route went back through g5_1 to reach g5_2');

    // A drafted act works with auto-advance.
    const st = { currentAct: ACTS.length, completed: new Set<string>() };
    const before = [...ACTS];
    setActiveGuide({ source: 't', updatedAt: 1, acts: [...before, ...drafts], zones: [] });
    assert.ok(applyZoneEntered(st, 'g5_town', false));
    assert.strictEqual(st.completed.size, 3);
    setActiveGuide(builtInGuide());
    assert.strictEqual(ACTS.length, before.length, 'reset to built-in');
  });

  await test('"Update from XileHUD" reads their real files and keeps recorded acts', async () => {
    // Stand-in for GitHub: serves XileHUD's actual files from the bundled copy.
    const dataDir = path.join(__dirname, '..', '..', 'src', 'data');
    const urls: string[] = [];
    const fakeFetch = async (url: string) => {
      urls.push(url);
      const file = url.split('/').pop()!;
      return { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8')) };
    };
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'poe2guide-')), 'guide.json');
    const store = new GuideStore(file, fakeFetch);
    const draft = { actNumber: 5, actName: 'Act 5 (recorded draft)', steps: [{ id: 'r1', type: 'navigation', zone: 'X', zoneId: 'g5_1', nextZoneId: 'g5_2', description: 'Go' }] };
    store.save({ ...builtInGuide(), acts: [...builtInGuide().acts, draft], zones: [{ id: 'g5_1', name: 'My name', act: 5 }] });

    const next = await store.downloadXileHud();
    assert.ok(urls.every((u) => u.startsWith('https://raw-githubusercontent-com.hhj520.top/XileHUD/poe_overlay/main/')));
    assert.strictEqual(next.acts.length, builtInGuide().acts.length);
    assert.strictEqual(next.acts.flatMap((a) => a.steps).length, builtInGuide().acts.flatMap((a) => a.steps).length, 'no steps lost in validation');
    const { keptDrafts } = store.replaceKeepingMine(next);
    assert.strictEqual(keptDrafts, 1, 'recorded act 5 kept');
    assert.strictEqual(lookupZone('g5_1')?.name, 'My name', 'zone name kept');

    // Survives a restart.
    setActiveGuide(builtInGuide());
    new GuideStore(file).load();
    assert.strictEqual(ACTS.length, builtInGuide().acts.length + 1);
    // Renaming a recorded zone updates the step text.
    const fresh = new GuideStore(file);
    fresh.save({ ...builtInGuide(), acts: [...builtInGuide().acts, { ...draft, steps: [{ ...draft.steps[0], description: 'Go to New zone g5_2' }] }], zones: [] });
    fresh.renameZone('G5_2', 'The Docks', 5);
    assert.strictEqual(ACTS[ACTS.length - 1].steps[0].description, 'Go to The Docks');
    fresh.renameZone('g5_2', 'Old Docks', 5);
    assert.strictEqual(ACTS[ACTS.length - 1].steps[0].description, 'Go to Old Docks');
    store.reset();
    assert.ok(!fs.existsSync(file));
    assert.strictEqual(ACTS.length, builtInGuide().acts.length);
  });

  await test('characters keep separate progress and switch from the log', () => {
    const s = defaultSettings();
    s.builds = [{ id: 'b1' } as any, { id: 'b2' } as any];
    s.guide.completed = ['x1', 'x2']; s.guide.currentAct = 2; s.activeBuildId = 'b1'; s.questsChecked = ['q1'];
    startWithoutCharacter(s);
    assert.strictEqual(s.characters.length, 1, 'existing progress became the first character');
    assert.strictEqual(s.activeCharacterId, null, 'app starts with no character loaded');
    assert.deepStrictEqual([s.guide.currentAct, s.guide.completed], [0, []]);
    switchTo(s, s.characters[0].id);
    assert.deepStrictEqual([s.guide.currentAct, s.guide.completed, s.activeBuildId], [2, ['x1', 'x2'], 'b1']);

    // First level-up names the unnamed character instead of creating a new one.
    onLevelUp(s, 'Gabor', 'Mercenary', 30);
    assert.strictEqual(s.characters.length, 1);
    assert.strictEqual(s.character.name, 'Gabor');

    // Its next level-up (before any switch or restart) still counts as you, not a stranger.
    assert.ok(!onLevelUp(s, 'Gabor', 'Witchhunter', 31));
    assert.deepStrictEqual([s.characters.length, s.character.level, s.character.className], [1, 31, 'Witchhunter']);

    // A brand new character (level 2) is created and switched to, with fresh progress.
    assert.ok(onLevelUp(s, 'AltMonk', 'Monk', 2));
    assert.strictEqual(s.characters.length, 2);
    assert.deepStrictEqual([s.guide.currentAct, s.guide.completed, s.activeBuildId, s.questsChecked], [0, [], null, []]);
    s.guide.completed = ['m1']; s.activeBuildId = 'b2';

    // Levelling the old character switches back and restores everything.
    assert.ok(onLevelUp(s, 'gabor', 'Mercenary', 31));
    assert.deepStrictEqual([s.guide.currentAct, s.guide.completed, s.activeBuildId, s.questsChecked, s.character.level], [2, ['x1', 'x2'], 'b1', ['q1'], 31]);

    // An unknown higher-level name (e.g. a party member) is only listed, never switched to.
    assert.ok(!onLevelUp(s, 'PartyFriend', 'Ranger', 40));
    assert.strictEqual(s.character.name, 'Gabor');
    const friend = s.characters.find((c) => c.name === 'PartyFriend')!;
    assert.ok(friend.seenOnly);
    assert.ok(!onLevelUp(s, 'PartyFriend', 'Ranger', 41), 'still not switched');
    assert.strictEqual(s.character.name, 'Gabor');

    // Picking it by hand makes it a real character.
    switchTo(s, friend.id);
    assert.ok(!friend.seenOnly);
    switchTo(s, s.characters[0].id);
    assert.ok(onLevelUp(s, 'PartyFriend', 'Ranger', 42), 'now it auto-switches');

    // Manual new character, then delete it: back to "no character".
    const manual = createCharacter(s, '');
    assert.strictEqual(s.activeCharacterId, manual.id);
    deleteCharacter(s, manual.id);
    assert.strictEqual(s.activeCharacterId, null);
    assert.ok(!s.characters.some((c) => c.id === manual.id));
  });

  await test('starts with no character and picks up new and existing ones from the log', () => {
    const s = defaultSettings();
    startWithoutCharacter(s);
    assert.deepStrictEqual([s.activeCharacterId, s.characters.length], [null, 0]);

    // Brand new character: The Riverbank creates it, the first level-up names it.
    assert.ok(onNewCharacterStart(s));
    assert.strictEqual(s.characters.length, 1);
    assert.ok(!onNewCharacterStart(s), 'only when no character is loaded');
    onLevelUp(s, 'NewGuy', 'Monk', 2);
    assert.deepStrictEqual([s.characters.length, s.character.name], [1, 'NewGuy']);
    s.guide.completed = ['n1'];

    // Restart: nothing loaded; an empty unnamed profile is cleaned away.
    createCharacter(s, '');
    startWithoutCharacter(s);
    assert.deepStrictEqual([s.activeCharacterId, s.characters.map((c) => c.name)], [null, ['NewGuy']]);

    // Existing character: picked up at its next level-up, progress restored.
    assert.ok(onLevelUp(s, 'NewGuy', 'Monk', 5));
    assert.deepStrictEqual([s.character.level, s.guide.completed], [5, ['n1']]);

    // A character the app has never seen, with nothing loaded, is created and loaded.
    startWithoutCharacter(s);
    assert.ok(onLevelUp(s, 'OldChar', 'Ranger', 40));
    assert.deepStrictEqual([s.character.name, s.characters.length], ['OldChar', 2]);

    // A death line also identifies a known character.
    startWithoutCharacter(s);
    assert.ok(onNamedInLog(s, 'newguy'));
    assert.strictEqual(s.character.name, 'NewGuy');
  });

  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : `\n      ${(r.err as Error)?.message || r.err}`}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}

main();
