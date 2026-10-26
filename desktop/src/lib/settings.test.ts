import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockIPC } from '@tauri-apps/api/mocks';
import { fakeStore } from '../test/fake-store';
import { textOn } from './contrast';

// Fresh modules per test, so each test gets its own LazyStore.
let settings: typeof import('./settings.svelte').settings;

const root = document.documentElement;
const accentVar = () => root.style.getPropertyValue('--accent-bg');

beforeEach(async () => {
  vi.resetModules();
  ({ settings } = await import('./settings.svelte'));
  root.removeAttribute('data-theme');
  root.style.removeProperty('--accent-bg');
  root.style.removeProperty('--primary-foreground');
});

describe('settings', () => {
  it('starts in Dark with the Blue accent and no Worker URL when nothing is saved', async () => {
    fakeStore();
    await settings.load();

    expect(settings.theme).toBe('dark');
    expect(settings.accent).toBe('blue');
    expect(settings.workerUrl).toBe('');
    expect(root.dataset.theme).toBe('dark');
    expect(accentVar()).toBe('#3584e4');
  });

  it('applies the saved theme, accent and Worker URL', async () => {
    fakeStore({ theme: 'light', accent: 'green', workerUrl: 'https://toesig.me.workers.dev' });
    await settings.load();

    expect(settings.theme).toBe('light');
    expect(settings.accent).toBe('green');
    expect(settings.workerUrl).toBe('https://toesig.me.workers.dev');
    expect(root.dataset.theme).toBe('light');
    expect(accentVar()).toBe('#3a944a');
  });

  it('falls back to Dark, Blue and no URL for unknown saved values', async () => {
    fakeStore({ theme: 'sepia', accent: 'mauve', workerUrl: 42 });
    await settings.load();

    expect(settings.theme).toBe('dark');
    expect(settings.accent).toBe('blue');
    expect(settings.workerUrl).toBe('');
  });

  it('treats a blank saved Worker URL as none', async () => {
    fakeStore({ workerUrl: '   ' });
    await settings.load();
    expect(settings.workerUrl).toBe('');
  });

  it('ignores a leftover key nothing reads any more', async () => {
    fakeStore({ theme: 'light', accent: 'teal', adminKey: 'should-never-be-here' });
    await settings.load();

    expect(settings.theme).toBe('light');
    expect(settings.accent).toBe('teal');
  });

  it('gives primary buttons the text colour that reads on the accent', async () => {
    fakeStore({ accent: 'blue' });
    await settings.load();
    expect(root.style.getPropertyValue('--primary-foreground')).toBe(textOn('#3584e4'));

    await settings.setAccent('yellow');
    expect(root.style.getPropertyValue('--primary-foreground')).toBe(textOn('#c88800'));
  });

  it('switches the theme immediately and saves it with the other settings', async () => {
    const store = fakeStore({ workerUrl: 'https://toesig.me.workers.dev' });
    await settings.load();

    const saved = settings.setTheme('light');
    expect(root.dataset.theme).toBe('light');

    await saved;
    expect(store.saves.at(-1)).toEqual({ theme: 'light', accent: 'blue', workerUrl: 'https://toesig.me.workers.dev' });
  });

  it('switches the accent immediately and saves it', async () => {
    const store = fakeStore();
    await settings.load();

    const saved = settings.setAccent('purple');
    expect(accentVar()).toBe('#9141ac');

    await saved;
    expect(store.saves.at(-1)).toEqual({ theme: 'dark', accent: 'purple', workerUrl: '' });
  });

  it('saves the Worker URL', async () => {
    const store = fakeStore();
    await settings.load();

    await settings.setWorkerUrl('https://toesig.me.workers.dev');
    expect(settings.workerUrl).toBe('https://toesig.me.workers.dev');
    expect(store.saves.at(-1)).toEqual({ theme: 'dark', accent: 'blue', workerUrl: 'https://toesig.me.workers.dev' });
  });

  it('never saves an API key', async () => {
    const store = fakeStore();
    await settings.load();
    await settings.setWorkerUrl('https://toesig.me.workers.dev');
    expect(Object.keys(store.saves.at(-1)!).sort()).toEqual(['accent', 'theme', 'workerUrl']);
  });

  it('saves quick changes in order, so the last save holds both', async () => {
    const store = fakeStore();
    await settings.load();

    const first = settings.setTheme('light');
    const second = settings.setAccent('teal');
    await Promise.all([first, second]);

    expect(store.saves).toEqual([
      { theme: 'light', accent: 'blue', workerUrl: '' },
      { theme: 'light', accent: 'teal', workerUrl: '' },
    ]);
  });

  it('reads and writes settings.json', async () => {
    const store = fakeStore();
    await settings.load();
    await settings.setTheme('light');

    expect(store.paths).toEqual(['settings.json']);
  });

  it('reports a failed save instead of swallowing it', async () => {
    mockIPC((cmd) => {
      if (cmd === 'plugin:store|load') return 1;
      if (cmd === 'plugin:store|get') return [null, false];
      if (cmd === 'plugin:store|save') throw new Error('disk full');
      return null;
    });
    await settings.load();

    // The change still applies, and the failure reaches the caller, which
    // logs it rather than losing it.
    const saving = settings.setTheme('light');
    expect(settings.theme).toBe('light');
    await expect(saving).rejects.toThrow('disk full');
  });

  it('keeps saving after a failure, and logs the failure', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let failNext = true;
    mockIPC((cmd) => {
      if (cmd === 'plugin:store|load') return 1;
      if (cmd === 'plugin:store|get') return [null, false];
      if (cmd === 'plugin:store|save') {
        if (failNext) {
          failNext = false;
          throw new Error('disk full');
        }
        return null;
      }
      return null;
    });
    await settings.load();

    const first = settings.setTheme('light').catch(() => {});
    const second = settings.setAccent('teal');
    await Promise.all([first, second]);

    expect(errors).toHaveBeenCalledWith('Could not save settings', expect.any(Error));
    expect(settings.accent).toBe('teal');
  });
});
