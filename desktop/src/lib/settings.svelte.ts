import { accentHex, DEFAULT_ACCENT, isAccentId, type AccentId } from './accents';
import { DEFAULT_THEME, isThemeId, type ThemeId } from '../themes';
import { textOn } from './contrast';
import { loadSettings, saveSettings } from './platform';

let theme = $state<ThemeId>(DEFAULT_THEME);
let accent = $state<AccentId>(DEFAULT_ACCENT);
let workerUrl = $state('');

function apply() {
  const root = document.documentElement;
  const hex = accentHex(accent);

  root.dataset.theme = theme;
  root.style.setProperty('--accent-bg', hex);
  // A filled primary button needs the text colour that reads on the accent,
  // which is white on some accents and black on others.
  root.style.setProperty('--primary-foreground', textOn(hex));
}

// Saves run one after another. Otherwise two quick changes interleave their
// store writes, and an earlier save can capture a later change half-written.
let saving: Promise<void> = Promise.resolve();

function save() {
  const values = { theme, accent, workerUrl };
  // A failed save still has to let the next one through, but the failure
  // itself is reported rather than dropped.
  saving = saving.catch((error: unknown) => {
    console.error('Could not save settings', error);
  });
  saving = saving.then(() => saveSettings(values));
  return saving;
}

export const settings = {
  get theme() {
    return theme;
  },
  get accent() {
    return accent;
  },
  // The Worker's address, or an empty string until one is saved.
  get workerUrl() {
    return workerUrl;
  },

  // Reads the saved settings and applies them. Unknown values fall back to
  // the defaults.
  async load() {
    const saved = await loadSettings();
    theme = isThemeId(saved.theme) ? saved.theme : DEFAULT_THEME;
    accent = isAccentId(saved.accent) ? saved.accent : DEFAULT_ACCENT;
    workerUrl = typeof saved.workerUrl === 'string' ? saved.workerUrl.trim() : '';
    apply();
  },

  // Applies the change at once, then saves it.
  setTheme(id: ThemeId) {
    theme = id;
    apply();
    return save();
  },

  setAccent(id: AccentId) {
    accent = id;
    apply();
    return save();
  },

  setWorkerUrl(url: string) {
    workerUrl = url;
    return save();
  },
};
