import { Given, Then, When } from '@wdio/cucumber-framework';
import { addMonitor, deleteAllMonitors, resetSites, runCron, setSiteStatus } from '../support/worker';
import { resolveColour } from './helpers';

const ROW = '[data-testid="monitor-row"]';
const SEARCH = 'input[aria-label="Search monitors"]';
const DETAIL = '[data-testid="monitor-detail"]';

// A monitor's row as the person sees it. This runs inside the page, so it can only use what it is given.
type RowInfo = {
  badge: string;
  status: string;
  badgeColour: string;
  cells: string[];
  cellColours: string[];
};

const readRow = (name: string): Promise<RowInfo | null> =>
  browser.execute((wanted) => {
    for (const row of document.querySelectorAll(
      '[data-testid="monitor-row"]',
    )) {
      if (row.querySelector('[data-testid="monitor-name"]')?.textContent?.trim() !== wanted) continue;
      const badge = row.querySelector<HTMLElement>('[data-testid="uptime-badge"]')!;
      const cells = [...row.querySelectorAll<HTMLElement>('[data-kind]')];
      return {
        badge: badge.textContent!.trim(),
        status: badge.dataset.status!,
        badgeColour: getComputedStyle(badge).backgroundColor,
        cells: cells.map((cell) => cell.dataset.kind!),
        cellColours: cells.map((cell) => getComputedStyle(cell).backgroundColor),
      };
    }
    return null;
  }, name);

const rowNames = (): Promise<string[]> =>
  browser.execute(() =>
    [...document.querySelectorAll('[data-testid="monitor-row"] [data-testid="monitor-name"]')].map(
      (name) => name.textContent!.trim(),
    ),
  );

async function waitForRow(name: string): Promise<RowInfo> {
  let row: RowInfo | null = null;
  await browser.waitUntil(async () => (row = await readRow(name)) !== null, {
    timeout: 10_000,
    timeoutMsg: `"${name}" did not appear in the list`,
  });
  return row!;
}

const COLOURS = { green: '--status-up', red: '--status-down', grey: '--status-idle' } as const;
type ColourName = keyof typeof COLOURS;
const kindOf = { green: 'up', red: 'down', grey: 'none' } as const;

const list = (names: string) => (names === '' ? [] : names.split(', '));

Given('the Worker has no monitors', async () => {
  await deleteAllMonitors();
});

Given('the test sites are working', async () => {
  await resetSites();
});

Given('the Worker has the monitors {string} and {string}', async (first: string, second: string) => {
  await addMonitor(first);
  await addMonitor(second);
});

Given('the Worker has run its checks {int} times', async (times: number) => {
  for (let i = 0; i < times; i++) await runCron();
});

Given('the test site for {string} is failing', async (name: string) => {
  await setSiteStatus(name, 503);
});

When('I search for {string}', async (text: string) => {
  await $(SEARCH).setValue(text);
});

When('I clear the search', async () => {
  await $(SEARCH).clearValue();
});

When('I select {string}', async (name: string) => {
  await waitForRow(name);
  for (const row of await $$(ROW)) {
    if ((await row.$('[data-testid="monitor-name"]').getText()).trim() === name) {
      await row.click();
      return;
    }
  }
  throw new Error(`No monitor named "${name}" in the list`);
});

Then('the list shows {string}', async (names: string) => {
  await browser.waitUntil(async () => JSON.stringify(await rowNames()) === JSON.stringify(list(names)), {
    timeout: 10_000,
    timeoutMsg: `The list did not show exactly: ${names}`,
  });
});

Then('the list shows no monitors', async () => {
  await browser.waitUntil(async () => (await rowNames()).length === 0, { timeout: 5_000 });
  await expect($('[data-testid="monitor-list"]')).toHaveText(expect.stringContaining('No monitors match your search.'));
});

Then('{string} has a {string} badge that is {word}', async (name: string, text: string, colour: string) => {
  const row = await waitForRow(name);
  expect(row.badge).toBe(text);
  expect(row.badgeColour).toBe(await resolveColour(`var(${COLOURS[colour as ColourName]})`));
});

Then('the last {int} heartbeats of {string} are green', async (count: number, name: string) => {
  const row = await waitForRow(name);
  expect(row.cells.slice(-count)).toEqual(Array(count).fill('up'));
  expect(new Set(row.cellColours.slice(-count))).toEqual(new Set([await resolveColour('var(--status-up)')]));
});

Then('the heartbeats of {string} before the last {int} are grey', async (name: string, count: number) => {
  const row = await waitForRow(name);
  const before = row.cells.slice(0, -count);
  expect(before.length).toBeGreaterThan(0);
  expect(new Set(before)).toEqual(new Set(['none']));
  expect(new Set(row.cellColours.slice(0, -count))).toEqual(new Set([await resolveColour('var(--status-idle)')]));
});

Then('the heartbeats of {string} are all grey', async (name: string) => {
  const row = await waitForRow(name);
  expect(row.cells.length).toBeGreaterThan(0);
  expect(new Set(row.cells)).toEqual(new Set(['none']));
});

Then('the last heartbeat of {string} is {word}', async (name: string, colour: string) => {
  const row = await waitForRow(name);
  expect(row.cells.at(-1)).toBe(kindOf[colour as ColourName]);
  expect(row.cellColours.at(-1)).toBe(await resolveColour(`var(${COLOURS[colour as ColourName]})`));
});

// The dashboard refreshes every 30 seconds, so the change can take that long to show.
Then(
  'within {int} seconds the last heartbeat of {string} is {word}',
  { timeout: 90_000 },
  async (seconds: number, name: string, colour: string) => {
    await browser.waitUntil(async () => (await readRow(name))?.cells.at(-1) === kindOf[colour as ColourName], {
      timeout: seconds * 1000,
      interval: 1_000,
      timeoutMsg: `The last heartbeat of "${name}" was not ${colour} after ${seconds} s`,
    });
  },
);

Then('the details show the name {string} and the URL {string}', async (name: string, url: string) => {
  await $(DETAIL).waitForDisplayed({ timeout: 10_000 });
  await expect($(`${DETAIL} h2`)).toHaveText(name);
  const link = $(`${DETAIL} a`);
  await expect(link).toHaveText(url);
  await expect(link).toHaveAttribute('href', url);
});

Then('the details have the buttons {string}', async (names: string) => {
  const texts: string[] = [];
  for (const button of await $$(`${DETAIL} button`)) texts.push((await button.getText()).trim());
  expect(texts).toEqual(list(names));
});

Then('the details show the status {string}', async (status: string) => {
  await browser.waitUntil(async () => (await $(`${DETAIL} [data-testid="monitor-status"]`).getText()).trim() === status, {
    timeout: 45_000,
    timeoutMsg: `The details did not show the status "${status}"`,
  });
});

Then('the details say {string}', async (text: string) => {
  await expect($(DETAIL)).toHaveText(expect.stringContaining(text));
});

Then('the details show the figures {string} and no certificate', async (titles: string) => {
  const shown: string[] = [];
  for (const group of await $$(`${DETAIL} [data-testid="stats"] [role="group"]`)) {
    shown.push((await group.$('span:first-child').getText()).trim());
  }
  expect(shown).toEqual(list(titles));
  expect(await $(DETAIL).getText()).not.toMatch(/cert/i);
});

Then('the figure {string} is {string}', async (label: string, value: string) => {
  await expect($(`${DETAIL} [role="group"][aria-label="${label}"] span:last-child`)).toHaveText(value);
});

Then('the response-time chart is drawn', async () => {
  const chart = '[data-testid="response-chart"]';
  await browser.waitUntil(
    () =>
      browser.execute((selector) => {
        const paths = [...document.querySelectorAll(`${selector} svg path`)];
        return paths.some((path) => (path.getAttribute('d') ?? '').length > 20);
      }, chart),
    { timeout: 10_000, timeoutMsg: 'The chart drew no line or area' },
  );
  // The time axis is in SAST, as 24-hour clock times.
  const labels = await browser.execute(
    (selector) => [...document.querySelectorAll(`${selector} svg text`)].map((text) => text.textContent!.trim()),
    chart,
  );
  expect(labels.filter((label) => /^\d{2}:\d{2}$/.test(label)).length).toBeGreaterThan(0);
});

Then('the dashboard says there are no monitors yet and points to {string}', async (button: string) => {
  const message = $('[data-testid="empty-state"]');
  await message.waitForDisplayed({ timeout: 10_000 });
  await expect(message).toHaveText(expect.stringContaining('No monitors yet'));
  await expect(message).toHaveText(expect.stringContaining(button));
  await expect($(`//main//button[normalize-space(.)="${button}"]`)).toBeDisplayed();
});
