import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import App from './App.svelte';
import { connection } from './lib/connection.svelte';
import { navigation } from './lib/navigation.svelte';
import { settings } from './lib/settings.svelte';
import { fakeStore } from './test/fake-store';

async function open(options: { workerUrl?: string; keySaved?: boolean }) {
  fakeStore(options.workerUrl === undefined ? {} : { workerUrl: options.workerUrl }, (cmd) => {
    if (cmd === 'key_status') return { saved: options.keySaved ?? false };
    if (cmd === 'api') return { monitors: [], limit: 20 };
    return undefined;
  });
  await settings.load();
  await connection.load();
  navigation.open(connection.configured ? 'dashboard' : 'settings');
  return render(App);
}

beforeEach(() => {
  navigation.open('settings');
});

describe('App', () => {
  it('shows the header and Settings with the connection fields on first start', async () => {
    await open({});

    expect(screen.getByTestId('app-header')).toBeTruthy();
    expect(screen.getByTestId('settings-page')).toBeTruthy();
    expect(screen.getByLabelText('Worker URL')).toBeTruthy();
    expect(screen.getByLabelText('Admin API key')).toBeTruthy();
  });

  it('shows the Dashboard when a connection is saved', async () => {
    await open({ workerUrl: 'https://toesig.me.workers.dev', keySaved: true });

    expect(screen.getByTestId('dashboard-page')).toBeTruthy();
    expect(screen.queryByTestId('settings-page')).toBeNull();
  });

  it('moves between the Dashboard and Settings with the header buttons', async () => {
    await open({ workerUrl: 'https://toesig.me.workers.dev', keySaved: true });

    await fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(screen.getByTestId('settings-page')).toBeTruthy());
    await fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    await waitFor(() => expect(screen.getByTestId('dashboard-page')).toBeTruthy());
  });

  it('leaves the screen alone when Status Page is clicked', async () => {
    await open({ workerUrl: 'https://toesig.me.workers.dev', keySaved: true });

    await fireEvent.click(screen.getByRole('button', { name: 'Status Page' }));
    expect(navigation.screen).toBe('dashboard');
    expect(screen.getByTestId('dashboard-page')).toBeTruthy();
  });
});
