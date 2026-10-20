import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/svelte';
import AppHeader from './AppHeader.svelte';

const nav = () => screen.getByRole('navigation', { name: 'Main' });

describe('AppHeader', () => {
  it('shows the logo and the name Toesig on the left', () => {
    render(AppHeader, { screen: 'dashboard', onselect: () => {} });
    const logo = screen.getByTestId('logo');
    expect(logo.textContent?.trim()).toBe('Toesig');
    expect(logo.querySelector('svg')).not.toBeNull();
  });

  it('lists Status Page, Dashboard and Settings, in that order', () => {
    render(AppHeader, { screen: 'dashboard', onselect: () => {} });
    expect(within(nav()).getAllByRole('button').map((b) => b.textContent?.trim())).toEqual([
      'Status Page',
      'Dashboard',
      'Settings',
    ]);
  });

  it('shows Status Page as disabled, and clicking it does nothing', async () => {
    const onselect = vi.fn();
    render(AppHeader, { screen: 'dashboard', onselect });
    const button = screen.getByRole('button', { name: 'Status Page' });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    await fireEvent.click(button);
    expect(onselect).not.toHaveBeenCalled();
  });

  it('opens the Dashboard and Settings', async () => {
    const onselect = vi.fn();
    render(AppHeader, { screen: 'dashboard', onselect });

    await fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(onselect).toHaveBeenLastCalledWith('settings');
    await fireEvent.click(screen.getByRole('button', { name: 'Dashboard' }));
    expect(onselect).toHaveBeenLastCalledWith('dashboard');
  });

  it.each([
    ['dashboard', 'Dashboard', 'Settings'],
    ['settings', 'Settings', 'Dashboard'],
  ] as const)('marks the %s button as the current page', (current, on, off) => {
    render(AppHeader, { screen: current, onselect: () => {} });
    expect(screen.getByRole('button', { name: on }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: off }).getAttribute('aria-current')).toBeNull();
    expect(screen.getByRole('button', { name: 'Status Page' }).getAttribute('aria-current')).toBeNull();
  });

  it('gives the current page button the primary style and the others not', () => {
    render(AppHeader, { screen: 'dashboard', onselect: () => {} });
    expect(screen.getByRole('button', { name: 'Dashboard' }).getAttribute('class')).toContain('bg-primary');
    expect(screen.getByRole('button', { name: 'Settings' }).getAttribute('class')).not.toContain('bg-primary');
  });
});
