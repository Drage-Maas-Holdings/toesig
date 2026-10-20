import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import MonitorForm from './MonitorForm.svelte';
import { dashboard } from '../dashboard/dashboard.svelte';
import { detailMonitor } from '../dashboard/fixtures';
import { settings } from '../../lib/settings.svelte';
import { fakeStore } from '../../test/fake-store';
import type { DetailMonitor } from '../dashboard/monitors';

type Call = { method: string; path: string; body?: Record<string, unknown> };

let calls: Call[];
let failure: unknown;

// The Worker the form saves to. `GET` answers the refresh after a save.
async function setup() {
  calls = [];
  failure = undefined;
  fakeStore({ workerUrl: 'https://toesig.example.workers.dev' }, (cmd, args) => {
    if (cmd !== 'api') return undefined;
    const { method, path, body } = args as Call;
    calls.push({ method, path, body });
    if (method !== 'GET' && failure !== undefined) return Promise.reject(failure);
    if (method === 'GET') return { monitors: [], limit: 20 };
    return method === 'POST' ? { id: 9, ...body } : { id: 1, ...body };
  });
  await settings.load();
  dashboard.reset();
}

const writes = () => calls.filter((c) => c.method !== 'GET');
const nameField = () => screen.getByLabelText('Name') as HTMLInputElement;
const urlField = () => screen.getByLabelText('URL') as HTMLInputElement;
const intervalField = () => screen.getByLabelText('Check every (seconds)') as HTMLInputElement;
const type = (field: HTMLElement, value: string) => fireEvent.input(field, { target: { value } });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));

function open(monitor: DetailMonitor | null = null) {
  const onclose = vi.fn();
  render(MonitorForm, { monitor, onclose });
  return { onclose };
}

// The message under a field is linked to it, so a screen reader reads it with the field.
const errorOf = (field: HTMLElement) => {
  const id = field.getAttribute('aria-describedby');
  return id ? document.getElementById(id)?.textContent?.trim() : undefined;
};

beforeEach(setup);

afterEach(() => {
  vi.useRealTimers();
});

describe('MonitorForm, adding', () => {
  it('is a dialog titled Add New Monitor, with the interval at 60 seconds', () => {
    open();
    expect(screen.getByRole('dialog', { name: 'Add New Monitor' })).toBeTruthy();
    expect(nameField().value).toBe('');
    expect(urlField().value).toBe('');
    expect(intervalField().value).toBe('60');
  });

  it('saves a new monitor with POST, refreshes the list and closes', async () => {
    const { onclose } = open();
    await type(nameField(), 'Church site');
    await type(urlField(), 'https://church.example/');
    await type(intervalField(), '300');
    await save();

    await waitFor(() => expect(onclose).toHaveBeenCalled());
    expect(writes()).toEqual([
      {
        method: 'POST',
        path: '/monitors',
        body: { name: 'Church site', url: 'https://church.example/', interval_s: 300, tags: [] },
      },
    ]);
    expect(calls.at(-1)).toEqual({ method: 'GET', path: '/monitors', body: undefined });
  });

  it('adds and removes tags, each with a colour from the accent palette', async () => {
    open();
    await type(screen.getByLabelText('Tag name'), '3rd-party');
    await fireEvent.click(screen.getByRole('button', { name: 'Orange' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    await type(screen.getByLabelText('Tag name'), 'public');
    await fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));

    expect(screen.getByText('3rd-party')).toBeTruthy();
    expect(screen.getByText('public')).toBeTruthy();
    expect((screen.getByLabelText('Tag name') as HTMLInputElement).value).toBe('');

    await fireEvent.click(screen.getByRole('button', { name: 'Remove tag public' }));
    expect(screen.queryByText('public')).toBeNull();

    await type(nameField(), 'Church site');
    await type(urlField(), 'https://church.example/');
    await save();
    await waitFor(() => expect(writes().length).toBe(1));
    expect(writes()[0].body?.tags).toEqual([{ name: '3rd-party', colour: 'orange' }]);
  });

  it('offers the nine accent colours for a tag', () => {
    open();
    const names = ['Blue', 'Teal', 'Green', 'Yellow', 'Orange', 'Red', 'Pink', 'Purple', 'Slate'];
    for (const name of names) expect(screen.getByRole('button', { name })).toBeTruthy();
  });

  it('adds a tag when Enter is pressed in the tag field, without saving the monitor', async () => {
    open();
    await type(screen.getByLabelText('Tag name'), 'public');
    await fireEvent.keyDown(screen.getByLabelText('Tag name'), { key: 'Enter' });

    expect(screen.getByText('public')).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it('refuses a tag with no name', async () => {
    open();
    await fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    expect(screen.getByText('Give each tag a name of 1 to 24 characters and a colour from the list.')).toBeTruthy();
  });

  it('cancels without saving', async () => {
    const { onclose } = open();
    await type(nameField(), 'Church site');
    await fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onclose).toHaveBeenCalled();
    expect(calls).toEqual([]);
  });
});

describe('MonitorForm, refusing bad values', () => {
  it('shows an empty name next to the Name field and saves nothing', async () => {
    open();
    await type(urlField(), 'https://church.example/');
    await save();

    expect(errorOf(nameField())).toBe('Enter a name of 1 to 60 characters.');
    expect(nameField().getAttribute('aria-invalid')).toBe('true');
    expect(urlField().getAttribute('aria-invalid')).not.toBe('true');
    expect(calls).toEqual([]);
  });

  it('shows a URL that is not http or https next to the URL field and saves nothing', async () => {
    open();
    await type(nameField(), 'Church site');
    await type(urlField(), 'church.example');
    await save();

    expect(errorOf(urlField())).toBe('Enter a URL that starts with http:// or https://.');
    expect(calls).toEqual([]);
  });

  it('shows an interval under 60 seconds next to its field and saves nothing', async () => {
    open();
    await type(nameField(), 'Church site');
    await type(urlField(), 'https://church.example/');
    await type(intervalField(), '30');
    await save();

    expect(errorOf(intervalField())).toBe('Enter a whole number of seconds from 60 to 86400.');
    expect(calls).toEqual([]);
  });

  it('clears a field error once the person fixes the value and saves', async () => {
    open();
    await save();
    expect(errorOf(nameField())).toBeTruthy();

    await type(nameField(), 'Church site');
    await type(urlField(), 'https://church.example/');
    await save();
    await waitFor(() => expect(writes().length).toBe(1));
    expect(errorOf(nameField())).toBeUndefined();
  });

  it('shows the Worker\'s message next to the field it names, and keeps the form open', async () => {
    const { onclose } = open();
    failure = { kind: 'invalid', field: 'url', message: 'Enter a URL that starts with http:// or https://.' };
    await type(nameField(), 'Church site');
    await type(urlField(), 'https://church.example/');
    await save();

    await waitFor(() => expect(errorOf(urlField())).toBe('Enter a URL that starts with http:// or https://.'));
    expect(onclose).not.toHaveBeenCalled();
  });

  it('shows the limit error for the whole form, and saves nothing', async () => {
    const { onclose } = open();
    failure = { kind: 'invalid', message: 'Toesig is limited to 20 monitors.' };
    await type(nameField(), 'Church site');
    await type(urlField(), 'https://church.example/');
    await save();

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Toesig is limited to 20 monitors.'));
    expect(onclose).not.toHaveBeenCalled();
    expect(nameField().getAttribute('aria-invalid')).not.toBe('true');
  });

  it('shows a connection failure for the whole form', async () => {
    open();
    failure = { kind: 'network', message: 'The Worker could not be reached.' };
    await type(nameField(), 'Church site');
    await type(urlField(), 'https://church.example/');
    await save();

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('The Worker could not be reached.'));
  });

  it('cannot be saved twice while it is saving', async () => {
    open();
    await type(nameField(), 'Church site');
    await type(urlField(), 'https://church.example/');
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(writes().length).toBe(1));
  });
});

describe('MonitorForm, editing', () => {
  const monitor = detailMonitor(4, {
    name: 'Church site',
    url: 'https://church.example/',
    interval_s: 300,
    tags: [{ name: '3rd-party', colour: 'teal' }],
  });

  it('opens with the current values', () => {
    open(monitor);
    expect(screen.getByRole('dialog', { name: 'Edit monitor' })).toBeTruthy();
    expect(nameField().value).toBe('Church site');
    expect(urlField().value).toBe('https://church.example/');
    expect(intervalField().value).toBe('300');
    expect(screen.getByText('3rd-party')).toBeTruthy();
  });

  it('saves only what changed, with PATCH', async () => {
    const { onclose } = open(monitor);
    await type(nameField(), 'Church website');
    await save();

    await waitFor(() => expect(onclose).toHaveBeenCalled());
    expect(writes()).toEqual([{ method: 'PATCH', path: '/monitors/4', body: { name: 'Church website' } }]);
    expect(calls.at(-1)?.method).toBe('GET');
  });

  it('closes without a request when nothing changed', async () => {
    const { onclose } = open(monitor);
    await save();

    await waitFor(() => expect(onclose).toHaveBeenCalled());
    expect(writes()).toEqual([]);
  });

  it('refuses a bad value the same way as when adding', async () => {
    open(monitor);
    await type(intervalField(), '10');
    await save();

    expect(errorOf(intervalField())).toBe('Enter a whole number of seconds from 60 to 86400.');
    expect(calls).toEqual([]);
  });
});
