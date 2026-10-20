import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { DEFAULT_THEME, themes } from './index';
import { contrast } from '../lib/contrast';

// Vitest empties CSS imports, even with ?raw, so read the files from disk.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const lightCss = read('./light.css');
const darkCss = read('./dark.css');
const appCss = read('../app.css');

function variableNames(css: string): string[] {
  return [...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]).sort();
}

function variable(css: string, name: string): string {
  const match = css.match(new RegExp(`${name}\\s*:\\s*([^;]+);`));
  if (!match) throw new Error(`No ${name}`);
  return match[1].trim();
}

describe('themes', () => {
  it('lists Light and Dark, with Dark as the default', () => {
    expect(themes.map(({ id, name }) => [id, name])).toEqual([
      ['light', 'Light'],
      ['dark', 'Dark'],
    ]);
    expect(DEFAULT_THEME).toBe('dark');
  });

  it('scopes each theme file to its own data-theme value', () => {
    expect(lightCss).toContain(':root[data-theme="light"]');
    expect(darkCss).toContain(':root[data-theme="dark"]');
  });

  it('sets the same colour variables in every theme', () => {
    expect(variableNames(lightCss)).toEqual(variableNames(darkCss));
  });

  it('sets the shadcn-svelte colours the app uses', () => {
    const names = variableNames(darkCss);
    for (const name of [
      '--background',
      '--foreground',
      '--card',
      '--card-foreground',
      '--popover',
      '--popover-foreground',
      '--primary',
      '--primary-foreground',
      '--secondary',
      '--secondary-foreground',
      '--muted',
      '--muted-foreground',
      '--accent',
      '--accent-foreground',
      '--destructive',
      '--border',
      '--input',
      '--ring',
      '--accent-text',
    ]) {
      expect(names).toContain(name);
    }
  });

  it('uses #1e1e1e for Dark and keeps Light light', () => {
    expect(variable(darkCss, '--background')).toBe('#1e1e1e');
    expect(variable(lightCss, '--background')).toBe('#fafafb');
  });

  it('follows the chosen accent for primary buttons and focus rings', () => {
    for (const css of [lightCss, darkCss]) {
      expect(variable(css, '--primary')).toBe('var(--accent-bg)');
      expect(variable(css, '--ring')).toBe('var(--accent-bg)');
    }
  });

  it('clamps the accent text colour for each theme', () => {
    expect(lightCss).toMatch(/--accent-text:\s*oklab\(from var\(--accent-bg\) min\(l, 0\.5\) a b\)/);
    expect(darkCss).toMatch(/--accent-text:\s*oklab\(from var\(--accent-bg\) max\(l, 0\.85\) a b\)/);
  });

  it('keeps body, muted, card and popover text readable', () => {
    for (const css of [lightCss, darkCss]) {
      const pairs: [string, string][] = [
        ['--foreground', '--background'],
        ['--muted-foreground', '--background'],
        ['--card-foreground', '--card'],
        ['--popover-foreground', '--popover'],
        ['--destructive', '--background'],
      ];
      for (const [text, background] of pairs) {
        expect(contrast(variable(css, text), variable(css, background)), `${text} on ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('status colours', () => {
  const statuses = ['up', 'down', 'idle'];

  it('sets a fill and a text colour for each status in every theme', () => {
    for (const css of [lightCss, darkCss]) {
      for (const status of statuses) {
        expect(variableNames(css)).toContain(`--status-${status}`);
        expect(variableNames(css)).toContain(`--status-${status}-foreground`);
      }
    }
  });

  it('keeps the text on a status badge readable', () => {
    for (const css of [lightCss, darkCss]) {
      for (const status of statuses) {
        const text = variable(css, `--status-${status}-foreground`);
        const fill = variable(css, `--status-${status}`);
        expect(contrast(text, fill), `${status} badge`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps the up and down bars visible against the card', () => {
    for (const css of [lightCss, darkCss]) {
      for (const status of ['up', 'down']) {
        expect(contrast(variable(css, `--status-${status}`), variable(css, '--card')), `${status} bar`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

describe('app.css', () => {
  it('imports Tailwind and the animate plugin', () => {
    expect(appCss).toContain("@import 'tailwindcss' source('./')");
    expect(appCss).toContain("@import 'tw-animate-css'");
  });

  it('reads the theme from data-theme, with no .dark class or mode-watcher', () => {
    expect(appCss).toContain('@custom-variant dark (&:where([data-theme="dark"], [data-theme="dark"] *))');
    expect(appCss).not.toContain('mode-watcher');
  });

  it('maps the shadcn colours to Tailwind utilities', () => {
    for (const name of [
      '--color-background',
      '--color-foreground',
      '--color-card',
      '--color-primary',
      '--color-muted',
      '--color-muted-foreground',
      '--color-border',
      '--color-ring',
      '--color-status-up',
      '--color-status-up-foreground',
      '--color-status-down',
      '--color-status-down-foreground',
      '--color-status-idle',
      '--color-status-idle-foreground',
      '--color-accent-text',
    ]) {
      expect(appCss).toContain(name);
    }
  });

  it('draws focus rings in the accent the user picked', () => {
    expect(appCss).toMatch(/:focus-visible\s*{[^}]*outline:[^;}]*var\(--ring\)/);
  });

  it('has no hand-written button or field classes left', () => {
    expect(appCss).not.toMatch(/\.btn-primary\s*\{/);
    expect(appCss).not.toMatch(/\.input\s*\{/);
  });
});
