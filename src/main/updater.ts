import { app } from 'electron';
import { autoUpdater } from 'electron-updater';

export type UpdateState = 'disabled' | 'idle' | 'checking' | 'none' | 'downloading' | 'ready' | 'error';
export interface UpdateStatus { state: UpdateState; message: string; current: string; version?: string; percent?: number }

const SIX_HOURS = 6 * 60 * 60 * 1000;

/**
 * Checks GitHub Releases for a newer version, downloads it in the background (only the
 * changed blocks when possible) and installs it on restart or the next quit.
 * Only works in the installed app: not when running from source or the old portable .exe.
 */
export class Updater {
  status: UpdateStatus = { state: 'idle', message: '', current: app.getVersion() };

  constructor(private onChange: () => void) {}

  private set(patch: Partial<UpdateStatus>) {
    this.status = { ...this.status, ...patch };
    this.onChange();
  }

  start() {
    if (!app.isPackaged) return this.set({ state: 'disabled', message: '只有安装版才能自动更新。' });
    if (process.env.PORTABLE_EXECUTABLE_DIR) return this.set({ state: 'disabled', message: '这是便携版。用安装包安装才能自动更新。' });
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.on('checking-for-update', () => this.set({ state: 'checking', message: '正在检查更新…' }));
    autoUpdater.on('update-not-available', () => this.set({ state: 'none', message: '已经是最新版本。' }));
    autoUpdater.on('update-available', (i) => this.set({ state: 'downloading', version: i.version, percent: 0, message: `正在下载 ${i.version} 版…` }));
    autoUpdater.on('download-progress', (p) => this.set({ percent: Math.round(p.percent), message: `正在下载 ${this.status.version} 版… ${Math.round(p.percent)}%` }));
    autoUpdater.on('update-downloaded', (i) => this.set({ state: 'ready', version: i.version, message: `${i.version} 版已下载好。重启插件安装（或者退出时自动安装）。` }));
    autoUpdater.on('error', (err) => this.fail(err));
    this.check();
    setInterval(() => this.check(), SIX_HOURS);
  }

  check() {
    if (this.status.state === 'disabled' || this.status.state === 'downloading' || this.status.state === 'ready') return;
    autoUpdater.checkForUpdates().catch((err) => this.fail(err));
  }

  install() {
    if (this.status.state === 'ready') autoUpdater.quitAndInstall(true, true);
  }

  private fail(err: unknown) {
    const msg = (err as Error)?.message || String(err);
    // No release published yet, or offline: not worth alarming anyone about.
    const quiet = /404|ENOENT|app-update\.yml|net::|ENOTFOUND|ETIMEDOUT|No published versions/i.test(msg);
    this.set({ state: 'error', message: quiet ? '连不上更新服务器，稍后会自动再试。' : `检查更新失败：${msg.split('\n')[0].slice(0, 160)}` });
  }
}
