import { Given, Then, When } from '@wdio/cucumber-framework';
import { rmSync } from 'node:fs';
import { ADMIN_KEY, WORKER_URL } from '../support/constants';
import { restartApp } from './app';
import { backend, DASHBOARD_PAGE, onlyScreen, secretFile, SETTINGS_PAGE } from './helpers';

// The store plugin keeps a loaded store in memory, so deleting the file isn't
// enough. Clear it through the real backend, as the app would.
Given('no connection is saved', async () => {
  await browser.tauri.execute(async ({ core }) => {
    const rid = await core.invoke('plugin:store|load', { path: 'settings.e2e.json', options: { autoSave: false } });
    await core.invoke('plugin:store|clear', { rid });
    await core.invoke('plugin:store|save', { rid });
  });
  rmSync(secretFile(), { force: true });
});

// Saves the local Worker's address and key the way a successful Save does, without the form.
Given('a working connection is saved', async () => {
  await browser.tauri.execute(async ({ core }, url) => {
    const rid = await core.invoke('plugin:store|load', { path: 'settings.e2e.json', options: { autoSave: false } });
    await core.invoke('plugin:store|set', { rid, key: 'workerUrl', value: url });
    await core.invoke('plugin:store|save', { rid });
  }, WORKER_URL);
  await backend('save_key', { key: ADMIN_KEY });
});

// Reloading the page resets the in-memory navigation state, as a fresh start
// does, without the cost of relaunching the app. The page reloads itself:
// WebDriver's refresh command sometimes hangs in a relaunched app. The marker
// tells the old page from the new one.
Given('the app has just started', async () => {
  await browser.execute(() => {
    (window as unknown as { __toesigOldPage?: boolean }).__toesigOldPage = true;
    setTimeout(() => location.reload(), 0);
  });
  await browser.waitUntil(
    async () => {
      try {
        return await browser.execute(
          () =>
            !(window as unknown as { __toesigOldPage?: boolean }).__toesigOldPage &&
            document.querySelector('[data-testid="app-shell"]') !== null,
        );
      } catch {
        return false; // The page is between documents.
      }
    },
    { timeout: 20_000, interval: 100, timeoutMsg: 'The app did not come back after reloading' },
  );
});

// Closes the app and starts it again on the same data folder, as a person quitting and reopening it.
When('the app restarts', async () => {
  await restartApp();
});

Then('the Settings screen is open', async () => {
  await onlyScreen(SETTINGS_PAGE);
  await expect($(`${SETTINGS_PAGE} h1`)).toHaveText('Settings');
});

Then('the Dashboard screen is open', async () => {
  await onlyScreen(DASHBOARD_PAGE);
});
