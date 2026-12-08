# PoE2 Leveling Overlay（中文版）

> 这是 [Hindukash/poe2-leveling-overlay](https://github.com/Hindukash/poe2-leveling-overlay) 的修改版（GPL-3.0-or-later）。
> 改动：界面文字全部改成中文（游戏名词保留英文）；左侧按钮加了中文标签；默认显示已完成的步骤（再点一次可以取消）；
> 修好了任务奖励页「显示全部章节」按钮看不见字的问题；任务奖励清单按 1.0 删掉了间章；自动更新改为从本仓库（livisliving/poe2-leveling-overlay）下载。
> 安装包在本仓库的 Releases 页面。

A small, readable leveling overlay for Path of Exile 2. Lite version inspired by [XileHUD](https://github.com/XileHUD/poe_overlay).

**What it does**
- **Act guide**: step-by-step route for Acts 1-4 and the three interludes. Ticks steps off by itself when you change zones (it reads the game's `Client.txt` log).
- **Build import**: paste a Path of Building code, a `pobb.in` / `poe.ninja` link, a Maxroll PoE2 guide or planner link, or a Mobalytics PoE2 build link. The overlay then shows:
  - **Gems**: the gem setup for your current act or level (or pick one yourself)
  - **Notes**: the guide's written notes, section by section
  - **Passive tree**: a separate window that highlights your nodes. Ones that are new in this stage are a different colour.
- **Guide updates**: one click downloads XileHUD's latest route from GitHub, or import a guide file (and save yours to share). Your changes never touch the built-in guide, and **Reset to built-in** always works.
- **Record mode**: for brand new acts. It records the zones you visit, your levels, deaths, NPC lines and quick notes, then turns them into a draft guide. New zones show by their game code until you name them.
- **Multiple characters**: each character keeps its own guide progress, build and quest rewards. Switch from the 👤 button on the overlay; it also switches by itself when the log shows one of your characters levelling up.
- **Rewards**: a checklist of quest rewards (passive points, spirit, resistances) with running totals.
- **Appearance**: four presets (Default, High contrast, Minimal, Large print), plus font, text size, line spacing, bold, text outline, every colour, background opacity, whole-window opacity, corner rounding and compact mode. Changes show live.

It never reads game memory and never sends keys to the game. It only reads `Client.txt`, the same file the game writes for itself.

## Install

Download **`PoE2-Leveling-Overlay-Setup-<version>.exe`** from the repository's **Releases** page and run it. It installs for your Windows user only (no admin needed) and adds Start Menu and desktop shortcuts. Windows may show a blue SmartScreen box because the app isn't signed: click **More info**, then **Run anyway**.

**Updates:** the app checks for a new version when it starts and every few hours, and downloads it in the background (only the changed parts when possible). When one is ready, the overlay says so. Right-click the tray icon and choose **Restart to update**, or it installs the next time you quit. Settings → General → **App updates** shows the status and has a **Check for updates** button.

**Uninstall:** Windows Settings → Apps → *PoE2 Leveling Overlay* → Uninstall. Your settings, characters and recordings stay in `%APPDATA%\PoE2 Leveling Overlay` in case you reinstall. Delete that folder too for a full clean-up.

**Publishing a new version (for the developer):** bump `version` in `package.json` and push to `main`. GitHub Actions builds the installer on Windows and publishes it as release `v<version>`; installed apps pick it up automatically.

## First-time setup from source (Windows)

1. Install **Node.js 20 or newer** from https://nodejs.org (the LTS version).
2. Open a terminal in this folder. In File Explorer, click the address bar, type `cmd` and press Enter.
3. Run:
   ```
   npm install
   npm start
   ```
4. The settings window opens on first run. Start Path of Exile 2, then click **Find it automatically** on the General tab.
5. In the game, use **Windowed** or **Windowed Fullscreen** display mode. Exclusive fullscreen hides overlays.

After that, `npm start` is all you need. Closing windows keeps the app running in the system tray (bottom right). Right-click the tray icon to quit.

To make a standalone `.exe` you can run without the terminal: `npm run dist`. It ends up in the `release` folder.

## Default hotkeys

| Action | Keys |
|---|---|
| Show / hide overlay | Ctrl+Shift+L |
| Click-through on / off (mouse goes to the game) | Ctrl+Shift+K |
| Tick the current step | Ctrl+Shift+Right |
| Undo the last tick | Ctrl+Shift+Left |
| Show / hide passive tree | Ctrl+Shift+T |
| Open settings | Ctrl+Shift+O |
| Add a note to the current zone (while recording) | Ctrl+Shift+M |

Change them in Settings, then Hotkeys.

## New acts (1.0) and recording

1. Settings, then **Recording**: tick **Record**. A red **● REC** shows on the overlay.
2. Play normally. Press **Ctrl+Shift+M** to note anything useful ("+2 passives from boss", "exit is north"). Enter saves, Esc cancels.
3. Afterwards, name the new zones on the Recording tab and click **Add recorded acts to my guide**. You get a draft route for the new acts that auto-advances like the others.
4. When XileHUD or someone else publishes a proper route, click **Update from XileHUD** or **Import guide file** on the Guide tab. Your recorded acts are kept until the new route covers them.

Recordings are saved as plain text files (one event per line) in `%APPDATA%\poe2-leveling-overlay\recordings`. Use **Open recordings folder** to find them, for example to have the route analysed later.

## Multiple characters

- Your current progress becomes your first character. It takes its name from the first level-up.
- **New character:** when a new character hits level 2, the app creates it with fresh progress and switches to it. Or click 👤, then **+ New character**.
- **Switching:** when one of your characters levels up, the app switches to its progress. Right after logging in, before any level-up, switch with the 👤 button.
- **Party play:** an unknown name above level 2 could be a party member, so it's only listed as "seen in log" and never switched to automatically. Pick it once in the menu if it's actually yours.
- Rename or delete characters in Settings, then General. The name must match the in-game name for auto-switching to work.

## Tips

- **Move** the overlay by dragging its header. **Resize** with the grip in the bottom-right corner, or type a size in Settings, then Appearance.
- Click any step to tick or untick it.
- If the guide gets out of sync, use ‹ › next to the act name, or tick steps by hand. "Catch up if I skip ahead" (Settings, then Guide) helps when you skip zones.
- Gems and tree are set to **Auto** by default. Auto picks the setup whose name matches your act or level ("Act 2", "Level 13-30"). Click ‹ › to choose one yourself, or **Auto** to go back.
- Lost the overlay off-screen? Right-click the tray icon, then **Reset window positions**.

## For developers

```
npm run build   # compile TypeScript
npm test        # quick self-checks (log parsing, guide logic, PoB import, tree)
npm run smoke   # opens the real app with fake data and saves screenshots to smoke-out/
```

Layout:
- `src/main/`: Electron main process
  - `clientLog.ts`: finds and tails Client.txt
  - `guide.ts`: auto-advance rules
  - `builds.ts`: import and auto-pick logic
  - `tree.ts`: tree highlighting
  - `store.ts`: settings and presets
  - `guideStore.ts`: custom guide, XileHUD download, import
  - `recorder.ts`: session recording and draft acts
  - `characters.ts`: per-character progress and auto-switching
  - `main.ts`: windows, tray, hotkeys, IPC
- `src/renderer/`: page scripts (overlay, settings, tree)
- `renderer/`: HTML and CSS
- `src/shared/`: PoB / Maxroll / Mobalytics parsers and tree builder, taken from XileHUD
- `src/data/`: act route, zone list, quest rewards and passive tree data, taken from XileHUD

Settings are saved in `%APPDATA%\poe2-leveling-overlay\settings.json`. Your own guide is saved in `guide.json` in the same folder, and recordings go in `recordings\`.

## License and credits

This project reuses code and data from **XileHUD** (https://github.com/XileHUD/poe_overlay, commit `179c514`), which is licensed under the GNU GPL v3. This project is therefore also GPL-3.0. See `LICENSE`. If you share it, share the source too.

Not affiliated with or endorsed by Grinding Gear Games.
