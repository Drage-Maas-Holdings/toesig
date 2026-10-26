import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/svelte';
import Appearance from './Appearance.svelte';
import { settings } from '../../lib/settings.svelte';
import { fakeStore } from '../../test/fake-store';

let store: ReturnType<typeof fakeStore>;

beforeEach(async () => {
  store = fakeStore();
  await settings.load();
});

const group = (name: string) => screen.getByRole('group', { name });
const pressed = (name: string) =>
  within(group(name))
    .getAllByRole('button')
    .filter((b) => b.getAttribute('aria-pressed') === 'true')
    .map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim());

describe('Appearance', () => {
  it('offers the themes from the theme list, with the current one chosen', () => {
    render(Appearance);

    expect(within(group('Theme')).getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['Light', 'Dark']);
    expect(pressed('Theme')).toEqual(['Dark']);
  });

  it('shows the nine accent swatches by name, with the current one chosen', () => {
    render(Appearance);

    expect(within(group('Accent colour')).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Blue',
      'Teal',
      'Green',
      'Yellow',
      'Orange',
      'Red',
      'Pink',
      'Purple',
      'Slate',
    ]);
    expect(pressed('Accent colour')).toEqual(['Blue']);
  });

  it('gives the chosen theme button the primary button style', () => {
    render(Appearance);

    expect(screen.getByRole('button', { name: 'Dark' }).getAttribute('class')).toContain('bg-primary');
    expect(screen.getByRole('button', { name: 'Light' }).getAttribute('class')).not.toContain('bg-primary');
  });

  it('applies and saves a theme as soon as it is chosen', async () => {
    render(Appearance);

    await fireEvent.click(screen.getByRole('button', { name: 'Light' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(pressed('Theme')).toEqual(['Light']);
    await vi.waitFor(() => expect(store.saves.at(-1)).toEqual({ theme: 'light', accent: 'blue', workerUrl: '' }));
  });

  it('applies and saves an accent as soon as it is chosen', async () => {
    render(Appearance);

    await fireEvent.click(screen.getByRole('button', { name: 'Purple' }));
    expect(document.documentElement.style.getPropertyValue('--accent-bg')).toBe('#9141ac');
    expect(pressed('Accent colour')).toEqual(['Purple']);
    await vi.waitFor(() => expect(store.saves.at(-1)).toEqual({ theme: 'dark', accent: 'purple', workerUrl: '' }));
  });
});
