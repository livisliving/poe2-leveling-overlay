import * as fs from 'fs';
import * as path from 'path';
import type { Appearance, Settings } from './types';

export const APPEARANCE_PRESETS: Record<string, Omit<Appearance, 'preset'>> = {
  Default: {
    fontFamily: 'Segoe UI', fontSize: 15, lineHeight: 1.4,
    textColor: '#f2efe6', mutedColor: '#b9b3a3', accentColor: '#d9a441', currentColor: '#ffd36b',
    bgColor: '#101014', bgOpacity: 82, windowOpacity: 100,
    textOutline: false, boldText: false, compact: false, typeRingColors: false, cornerRadius: 8,
  },
  'High contrast': {
    fontFamily: 'Segoe UI', fontSize: 18, lineHeight: 1.45,
    textColor: '#ffffff', mutedColor: '#e0e0e0', accentColor: '#ffcc00', currentColor: '#00e5ff',
    bgColor: '#000000', bgOpacity: 92, windowOpacity: 100,
    textOutline: true, boldText: true, compact: false, typeRingColors: false, cornerRadius: 6,
  },
  Minimal: {
    fontFamily: 'Segoe UI', fontSize: 14, lineHeight: 1.3,
    textColor: '#ffffff', mutedColor: '#cfcfcf', accentColor: '#9ad0ff', currentColor: '#ffe08a',
    bgColor: '#000000', bgOpacity: 35, windowOpacity: 100,
    textOutline: true, boldText: false, compact: true, typeRingColors: false, cornerRadius: 4,
  },
  'Large print': {
    fontFamily: 'Verdana', fontSize: 22, lineHeight: 1.5,
    textColor: '#fffbea', mutedColor: '#e8dfc4', accentColor: '#ffb84d', currentColor: '#ffe600',
    bgColor: '#0b0b0b', bgOpacity: 90, windowOpacity: 100,
    textOutline: true, boldText: true, compact: false, typeRingColors: false, cornerRadius: 8,
  },
};

export function defaultSettings(): Settings {
  return {
    clientTxtPath: '',
    appearance: { preset: 'Default', ...APPEARANCE_PRESETS.Default },
    hotkeys: {
      toggleOverlay: 'Ctrl+Shift+L',
      clickThrough: 'Ctrl+Shift+K',
      nextStep: 'Ctrl+Shift+Right',
      prevStep: 'Ctrl+Shift+Left',
      toggleTree: 'Ctrl+Shift+T',
      openSettings: 'Ctrl+Shift+O',
      addNote: 'Ctrl+Shift+M',
    },
    guide: {
      currentAct: 0, completed: [], autoAdvance: true, catchUp: true,
      showHints: true, showOptional: true, showCompleted: true, upcomingCount: 8, record: false,
    },
    builds: [],
    activeBuildId: null,
    pinnedSkillSet: null,
    pinnedTreeSpec: null,
    questsChecked: [],
    character: { name: '', className: '', level: 1 },
    lastZone: null,
    characters: [],
    activeCharacterId: null,
    overlayTab: 'guide',
    overlayBounds: null,
    treeBounds: null,
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Fill missing keys from defaults so older settings files keep working after updates. */
export function mergeDefaults<T>(defaults: T, saved: unknown): T {
  if (!isPlainObject(defaults) || !isPlainObject(saved)) {
    return (saved === undefined ? defaults : saved) as T;
  }
  const out: Record<string, unknown> = { ...defaults };
  for (const key of Object.keys(defaults)) {
    if (key in saved) out[key] = mergeDefaults((defaults as any)[key], saved[key]);
  }
  return out as T;
}

export class SettingsStore {
  private data: Settings;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(private readonly filePath: string) {
    this.data = this.load();
  }

  private load(): Settings {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return mergeDefaults(defaultSettings(), raw);
    } catch {
      return defaultSettings();
    }
  }

  get(): Settings {
    return this.data;
  }

  update(patch: (s: Settings) => void): Settings {
    patch(this.data);
    this.scheduleSave();
    return this.data;
  }

  private scheduleSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 300);
  }

  /** Write via a temp file so a crash mid-write can't corrupt settings. */
  flush() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = this.filePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.error('[Settings] Failed to save:', err);
    }
  }
}
