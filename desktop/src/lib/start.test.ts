import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeStore } from '../test/fake-store';

// Fresh modules per test, because the settings, the connection and the
// navigation each hold their state at module level.
async function start(options: { workerUrl?: string; keySaved?: boolean; keyStatusFails?: boolean }) {
  vi.resetModules();
  fakeStore(options.workerUrl === undefined ? {} : { workerUrl: options.workerUrl }, (cmd) => {
    if (cmd !== 'key_status') return undefined;
    if (options.keyStatusFails) throw { kind: 'storage', message: 'The keyring is locked.' };
    return { saved: options.keySaved ?? false };
  });
  const { navigation } = await import('./navigation.svelte');
  const { startApp } = await import('./start');
  await startApp();
  return navigation.screen;
}

beforeEach(() => {
  document.documentElement.removeAttribute('data-theme');
});

describe('startApp', () => {
  it('opens on Settings when no Worker URL or key is saved', async () => {
    expect(await start({})).toBe('settings');
  });

  it('opens on Settings when only the Worker URL is saved', async () => {
    expect(await start({ workerUrl: 'https://toesig.me.workers.dev', keySaved: false })).toBe('settings');
  });

  it('opens on Settings when only the key is saved', async () => {
    expect(await start({ keySaved: true })).toBe('settings');
  });

  it('opens on the Dashboard when both are saved', async () => {
    expect(await start({ workerUrl: 'https://toesig.me.workers.dev', keySaved: true })).toBe('dashboard');
  });

  it('opens on Settings when the keyring cannot be read, so the error shows there', async () => {
    expect(await start({ workerUrl: 'https://toesig.me.workers.dev', keyStatusFails: true })).toBe('settings');
  });

  it('applies the saved theme before it returns', async () => {
    vi.resetModules();
    fakeStore({ theme: 'light' }, () => ({ saved: false }));
    const { startApp } = await import('./start');
    await startApp();
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});
