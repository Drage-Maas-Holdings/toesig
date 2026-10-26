import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import Connection from './Connection.svelte';
import { connection } from '../../lib/connection.svelte';
import { settings } from '../../lib/settings.svelte';
import { fakeStore } from '../../test/fake-store';

type Call = { cmd: string; args: Record<string, unknown> };

let calls: Call[];
let store: ReturnType<typeof fakeStore>;

// The backend the form talks to. `api` answers the connection check, and `keySaved` is what
// the keyring holds, which `save_key` changes.
async function setup(
  options: {
    workerUrl?: string;
    keySaved?: boolean;
    api?: (args: Record<string, unknown>) => unknown;
    keyStatus?: () => unknown;
  } = {},
) {
  calls = [];
  let keySaved = options.keySaved ?? false;
  store = fakeStore(options.workerUrl === undefined ? {} : { workerUrl: options.workerUrl }, (cmd, args) => {
    calls.push({ cmd, args: (args ?? {}) as Record<string, unknown> });
    if (cmd === 'key_status') return options.keyStatus ? options.keyStatus() : { saved: keySaved };
    if (cmd === 'save_key') {
      keySaved = true;
      return null;
    }
    if (cmd === 'api') return options.api ? options.api((args ?? {}) as Record<string, unknown>) : { monitors: [], limit: 20 };
    return undefined;
  });
  await settings.load();
  await connection.load();
}

const urlField = () => screen.getByLabelText('Worker URL') as HTMLInputElement;
const keyField = () => screen.getByLabelText('Admin API key') as HTMLInputElement;
const saveButton = () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
const type = (field: HTMLElement, value: string) => fireEvent.input(field, { target: { value } });
const commands = () => calls.map((c) => c.cmd);

async function fillAndSave(url: string, key: string) {
  await type(urlField(), url);
  await type(keyField(), key);
  await fireEvent.click(saveButton());
}

beforeEach(() => {
  calls = [];
});

describe('Connection', () => {
  it('starts with empty fields, Save disabled and nothing claimed', async () => {
    await setup();
    render(Connection);

    expect(urlField().value).toBe('');
    expect(keyField().value).toBe('');
    expect(keyField().type).toBe('password');
    expect(saveButton().disabled).toBe(true);
    expect(screen.queryByText('Connected')).toBeNull();
    expect(commands()).not.toContain('api');
  });

  it('enables Save once both the URL and the key are typed', async () => {
    await setup();
    render(Connection);

    await type(urlField(), 'https://toesig.me.workers.dev');
    expect(saveButton().disabled).toBe(true);
    await type(keyField(), 'secret');
    expect(saveButton().disabled).toBe(false);
  });

  it('saves the key, checks GET /monitors with the typed URL, and says Connected', async () => {
    await setup();
    render(Connection);

    await fillAndSave('https://toesig.me.workers.dev', '  secret-key  ');

    expect(await screen.findByText('Connected')).toBeTruthy();
    expect(calls.filter((c) => c.cmd === 'save_key')).toEqual([{ cmd: 'save_key', args: { key: 'secret-key' } }]);
    expect(calls.filter((c) => c.cmd === 'api').at(-1)?.args).toEqual({
      baseUrl: 'https://toesig.me.workers.dev',
      method: 'GET',
      path: '/monitors',
    });
    // The key is saved before the check, because `api` reads it from the keyring.
    expect(commands().indexOf('save_key')).toBeLessThan(commands().indexOf('api'));
  });

  it('keeps the Worker URL only after the Worker accepted the key', async () => {
    await setup();
    render(Connection);

    await fillAndSave('https://toesig.me.workers.dev', 'secret');
    await screen.findByText('Connected');

    expect(settings.workerUrl).toBe('https://toesig.me.workers.dev');
    expect(store.saves.at(-1)?.workerUrl).toBe('https://toesig.me.workers.dev');
  });

  it('trims the URL and its trailing slashes', async () => {
    await setup();
    render(Connection);

    await fillAndSave('  https://toesig.me.workers.dev//  ', 'secret');
    await screen.findByText('Connected');
    expect(settings.workerUrl).toBe('https://toesig.me.workers.dev');
  });

  it('clears the key field, and the key is nowhere on the page or in the settings', async () => {
    await setup();
    render(Connection);

    await fillAndSave('https://toesig.me.workers.dev', 'dummy-key-0123');
    await screen.findByText('Connected');

    expect(keyField().value).toBe('');
    expect(document.body.innerHTML).not.toContain('dummy-key-0123');
    expect(JSON.stringify(store.saves)).not.toContain('dummy-key-0123');
  });

  it.each([
    ['network', 'The Worker could not be reached. Check the Worker URL and your connection.'],
    ['rejected_key', 'The Worker rejected the API key.'],
    ['invalid', 'That address did not answer like a Toesig Worker. Check the Worker URL.'],
    ['no_key', 'Enter the admin API key in Settings.'],
    ['storage', 'The system keyring failed: locked'],
  ])('shows the message of a %s error and does not keep the URL', async (kind, message) => {
    await setup({
      api: () => {
        throw { kind, message };
      },
    });
    render(Connection);

    await fillAndSave('https://toesig.me.workers.dev', 'secret');

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(message);
    expect(screen.queryByText('Connected')).toBeNull();
    expect(settings.workerUrl).toBe('');
    expect(store.saves.some((saved) => saved.workerUrl)).toBe(false);
  });

  it('refuses a URL that is not http or https without asking the backend', async () => {
    await setup();
    render(Connection);

    await fillAndSave('toesig.me.workers.dev', 'secret');

    expect((await screen.findByRole('alert')).textContent).toContain('starts with http:// or https://');
    expect(commands()).not.toContain('save_key');
    expect(commands()).not.toContain('api');
  });

  it('can be saved again after an error', async () => {
    let answers = 0;
    await setup({
      api: () => {
        if (answers++ === 0) throw { kind: 'rejected_key', message: 'The Worker rejected the API key.' };
        return { monitors: [], limit: 20 };
      },
    });
    render(Connection);

    await fillAndSave('https://toesig.me.workers.dev', 'wrong');
    await screen.findByRole('alert');
    await type(keyField(), 'right');
    await fireEvent.click(saveButton());

    expect(await screen.findByText('Connected')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  describe('with a connection already saved', () => {
    it('checks it when the form opens and says Connected', async () => {
      await setup({ workerUrl: 'https://toesig.me.workers.dev', keySaved: true });
      render(Connection);

      expect(urlField().value).toBe('https://toesig.me.workers.dev');
      expect(await screen.findByText('Connected')).toBeTruthy();
      expect(calls.filter((c) => c.cmd === 'api').at(-1)?.args.baseUrl).toBe('https://toesig.me.workers.dev');
    });

    it('says the key was rejected when the Worker refuses the saved key', async () => {
      await setup({
        workerUrl: 'https://toesig.me.workers.dev',
        keySaved: true,
        api: () => {
          throw { kind: 'rejected_key', message: 'The Worker rejected the API key.' };
        },
      });
      render(Connection);

      expect((await screen.findByRole('alert')).textContent).toContain('rejected the API key');
      expect(screen.queryByText('Connected')).toBeNull();
    });

    it('says a key is saved without showing it, and lets Save keep the key', async () => {
      await setup({ workerUrl: 'https://toesig.me.workers.dev', keySaved: true });
      render(Connection);

      expect(keyField().value).toBe('');
      expect(keyField().placeholder).toContain('Saved');
      expect(saveButton().disabled).toBe(false);

      await type(urlField(), 'https://other.me.workers.dev');
      await fireEvent.click(saveButton());
      await waitFor(() => expect(settings.workerUrl).toBe('https://other.me.workers.dev'));
      expect(commands()).not.toContain('save_key');
    });
  });

  describe('when the keyring cannot be read', () => {
    it('shows the error with a Retry button that asks again', async () => {
      let healthy = false;
      await setup({
        keyStatus: () => {
          if (!healthy) throw { kind: 'storage', message: 'The system keyring failed: locked' };
          return { saved: false };
        },
      });
      render(Connection);

      expect((await screen.findByRole('alert')).textContent).toContain('The system keyring failed: locked');

      healthy = true;
      await fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });
  });
});
