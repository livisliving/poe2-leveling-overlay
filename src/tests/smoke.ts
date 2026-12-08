// Headless smoke test: starts the real app with a temp profile, feeds it a fake Client.txt
// and a PoB code, and saves screenshots of each window to ./smoke-out.
// Run: npm run build && electron dist/tests/smoke.js
import { app, BrowserWindow } from 'electron';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { nodeLookupPoe2v44 } from '../shared/pob/treeLoader';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'poe2-smoke-'));
const outDir = path.join(__dirname, '..', '..', 'smoke-out');
fs.mkdirSync(outDir, { recursive: true });
const logFile = path.join(tmp, 'Client.txt');
fs.writeFileSync(logFile, '');
app.setPath('userData', path.join(tmp, 'profile'));
fs.mkdirSync(app.getPath('userData'), { recursive: true });
fs.writeFileSync(path.join(app.getPath('userData'), 'settings.json'), JSON.stringify({ clientTxtPath: logFile, guide: { record: true } }));

const errors: string[] = [];
app.on('web-contents-created', (_e, wc) => {
  wc.on('console-message', (_ev, level, message, line, source) => {
    if (level >= 2) errors.push(`${path.basename(source)}:${line} ${message}`);
  });
  wc.on('render-process-gone', (_ev, d) => errors.push(`renderer gone: ${d.reason}`));
});

require('../main/main');

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const byFile = (name: string) => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes(name));

async function shot(name: string, file: string) {
  const w = byFile(file);
  if (!w) { errors.push(`window ${file} not open`); return; }
  const img = await w.webContents.capturePage();
  fs.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG());
}

app.whenReady().then(async () => {
  await wait(2500);
  await shot('0-overlay-no-character', 'overlay.html');
  const line = (code: string) => `2026/11/26 22:00:00 1 a [DEBUG Client 1] Generating level 1 area "${code}" with seed 1\n`;
  fs.appendFileSync(logFile, line('G1_1') + line('G1_TOWN') + '2026/11/26 22:00:01 1 a [INFO Client 1] : Tester (Mercenary) is now level 4\n');
  await wait(1500);
  await shot('1-overlay-guide', 'overlay.html');

  // Side rail starts collapsed; the chevron opens it.
  const ov = byFile('overlay.html');
  const railCollapsed = () => ov?.webContents.executeJavaScript(`document.getElementById('rail').classList.contains('collapsed')`);
  if (!(await railCollapsed())) errors.push('rail should start collapsed');
  await ov?.webContents.executeJavaScript(`document.getElementById('btnRail').click()`);
  await wait(300);
  if (await railCollapsed()) errors.push('chevron did not open the rail');
  await shot('1b-overlay-rail-open', 'overlay.html');
  await ov?.webContents.executeJavaScript(`document.getElementById('btnRail').click()`);
  await wait(300);
  if (!(await railCollapsed())) errors.push('chevron did not close the rail');

  // Misclick: town -> Clearfell ticks the route, walking straight back to town unticks it again.
  const done = async () => (await ov?.webContents.executeJavaScript(`api.invoke('state:get')`))?.settings.guide.completed.length;
  const before = await done();
  fs.appendFileSync(logFile, line('G1_2'));
  await wait(1200);
  const afterMisclick = await done();
  fs.appendFileSync(logFile, line('G1_TOWN'));
  await wait(1200);
  const afterBack = await done();
  console.log(`misclick check: before=${before} afterMisclick=${afterMisclick} afterBack=${afterBack}`);
  if (!(afterMisclick > before)) errors.push(`entering the next zone ticked nothing (${before} -> ${afterMisclick})`);
  if (afterBack !== before) errors.push(`walking back did not restore the steps (${before} -> ${afterBack})`);

  const ids = Object.entries(nodeLookupPoe2v44).filter(([, n]) => n.k === 'Notable').slice(0, 6).map(([id]) => id);
  const xml = `<PathOfBuilding2><Build level="40" className="Mercenary" ascendClassName="Witchhunter"/>
    <Tree><Spec title="Act 1" nodes="${ids.slice(0, 3).join(',')}"/><Spec title="Act 2" nodes="${ids.join(',')}"/></Tree>
    <Skills><SkillSet id="1" title="Act 1"><Skill enabled="true" label="Main"><Gem nameSpec="Explosive Grenade" level="3" enabled="true"/><Gem nameSpec="Rapid Shot" level="1" enabled="true" skillId="SupportRapidShot"/></Skill></SkillSet></Skills>
    <Notes>## Leveling
Use **grenades** until level 12.
- Get Explosive Grenade first
- Pick up Gas Grenade in act 2</Notes></PathOfBuilding2>`;
  const code = zlib.deflateSync(Buffer.from(xml)).toString('base64');

  await byFile('overlay.html')?.webContents.executeJavaScript(`api.invoke('window:openSettings')`);
  await wait(1500);
  const settings = byFile('settings.html');
  if (!settings) errors.push('settings window not open');
  const res = await settings?.webContents.executeJavaScript(`api.invoke('build:import', ${JSON.stringify(code)})`);
  if (!res?.ok) errors.push(`import failed: ${JSON.stringify(res)}`);
  await wait(600);
  await settings?.webContents.executeJavaScript(`showTab('appearance')`);
  await wait(300);
  await shot('2-settings-appearance', 'settings.html');
  await settings?.webContents.executeJavaScript(`showTab('builds')`);
  await wait(300);
  await shot('3-settings-builds', 'settings.html');

  const overlay = byFile('overlay.html');
  for (const tab of ['gems', 'notes', 'rewards']) {
    await overlay?.webContents.executeJavaScript(`api.invoke('settings:patch', { overlayTab: '${tab}' })`);
    await wait(400);
    await shot(`4-overlay-${tab}`, 'overlay.html');
  }
  await overlay?.webContents.executeJavaScript(`api.invoke('appearance:preset', 'High contrast')`);
  await overlay?.webContents.executeJavaScript(`api.invoke('settings:patch', { overlayTab: 'guide' })`);
  await wait(400);
  await shot('5-overlay-high-contrast', 'overlay.html');

  await overlay?.webContents.executeJavaScript(`api.invoke('window:toggleTree')`);
  await wait(3000);
  await shot('6-tree', 'tree.html');

  // Guide sources: real download from XileHUD's GitHub, then a made-up new act 5 recorded in play.
  const xile = await settings?.webContents.executeJavaScript(`api.invoke('guide:updateXile')`);
  // Not an error: this needs internet access to raw.githubusercontent.com.
  if (!xile?.ok) console.log(`(note) XileHUD download unavailable here: ${xile?.error}`);
  fs.appendFileSync(logFile, line('G5_1') + '2026/11/26 23:00:01 1 a [INFO Client 1] Sister Ilsa: Welcome, exile.\n');
  await wait(1200);
  await settings?.webContents.executeJavaScript(`api.invoke('note:save', 'Boss drops +2 passives, exit is north')`);
  fs.appendFileSync(logFile, line('G5_town') + line('G5_2') + '2026/11/26 23:00:09 1 a [INFO Client 1] : Tester has been slain.\n');
  await wait(1200);
  await settings?.webContents.executeJavaScript(`api.invoke('zones:rename', 'g5_1', 'The Burning Shore')`);
  const drafted = await settings?.webContents.executeJavaScript(`api.invoke('guide:addRecorded')`);
  if (!drafted?.ok) errors.push(`draft failed: ${JSON.stringify(drafted)}`);
  await settings?.webContents.executeJavaScript(`showTab('recording'); stLoadRecordings()`);
  await wait(800);
  await shot('7-settings-recording', 'settings.html');
  await settings?.webContents.executeJavaScript(`showTab('guide')`);
  await wait(300);
  await shot('8-settings-guide', 'settings.html');
  const acts = await overlay?.webContents.executeJavaScript(`api.invoke('static:get').then(s => s.acts.length)`);
  await overlay?.webContents.executeJavaScript(`api.invoke('appearance:preset', 'Default').then(() => api.invoke('guide:setAct', ${acts - 1}))`);
  await wait(600);
  await shot('9-overlay-recorded-act', 'overlay.html');

  // Characters: a new character levels up for the first time, then open the picker.
  fs.appendFileSync(logFile, '2026/11/26 23:10:00 1 a [INFO Client 1] : AltMonk (Monk) is now level 2\n');
  await wait(1200);
  await overlay?.webContents.executeJavaScript(`document.getElementById('charBtn').click()`);
  await wait(400);
  await shot('10-overlay-characters', 'overlay.html');
  await settings?.webContents.executeJavaScript(`showTab('general')`);
  await wait(400);
  await shot('11-settings-characters', 'settings.html');

  const state = await overlay?.webContents.executeJavaScript(`api.invoke('state:get')`);
  const summary = {
    errors,
    zone: state?.settings.lastZone,
    level: state?.settings.character.level,
    completedSteps: state?.settings.guide.completed.length,
    clientTxt: state?.status.clientTxt,
    build: state?.activeBuild?.name,
    guide: state?.guide,
    characters: state?.settings.characters.map((c: any) => c.name),
    activeCharacter: state?.settings.character.name,
    xile: xile?.message,
    drafted: drafted?.message,
  };
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log('SMOKE SUMMARY', JSON.stringify(summary, null, 2));
  app.exit(errors.length ? 1 : 0);
});
