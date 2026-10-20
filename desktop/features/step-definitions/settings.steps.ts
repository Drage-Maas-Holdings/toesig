import { Then, When } from '@wdio/cucumber-framework';
import { readFileSync } from 'node:fs';
import { ADMIN_KEY, WORKER_URL } from '../support/constants';
import { secretFile, typeInto } from './helpers';

const URL_FIELD = '#worker-url';
const KEY_FIELD = '#admin-api-key';
const FORM = '//form[@aria-labelledby="connection-label"]';
const saveButton = () => $(`${FORM}//button[normalize-space(.)="Save"]`);

async function saveConnection(url: string, key: string) {
  await $(URL_FIELD).waitForDisplayed({ timeout: 5_000 });
  await typeInto($(URL_FIELD), url);
  await typeInto($(KEY_FIELD), key);
  await saveButton().click();
}

When('I save the connection with the local Worker and the key {string}', async (key: string) => {
  await saveConnection(WORKER_URL, key);
});

When('I save the connection with the Worker URL {string} and the key {string}', async (url: string, key: string) => {
  await saveConnection(url, key);
});

Then('the Worker URL and API key fields are empty', async () => {
  await $(URL_FIELD).waitForDisplayed({ timeout: 5_000 });
  await expect($(URL_FIELD)).toHaveValue('');
  await expect($(KEY_FIELD)).toHaveValue('');
  await expect(saveButton()).toBeDisabled();
});

Then('Settings shows {string}', async (text: string) => {
  await $(`//p[@role="status"][normalize-space(.)="${text}"]`).waitForDisplayed({ timeout: 15_000 });
});

Then('Settings does not show {string}', async (text: string) => {
  // The check finishes before the message shows, so the alert comes first in every scenario that asks this.
  await expect($(`//p[@role="status"][normalize-space(.)="${text}"]`)).not.toExist();
});

Then('Settings says {string}', async (text: string) => {
  const alert = $('p[role="alert"]');
  await alert.waitForDisplayed({ timeout: 15_000 });
  await expect(alert).toHaveText(expect.stringContaining(text));
});

Then('the Worker URL field shows the local Worker', async () => {
  await $(URL_FIELD).waitForDisplayed({ timeout: 5_000 });
  await expect($(URL_FIELD)).toHaveValue(WORKER_URL);
});

// The end-to-end build keeps the key in a file where a release build uses the system
// keyring. Either way it is outside the settings file and the page.
Then('the key is in the credential store and nowhere in the settings file or the page', async () => {
  expect(readFileSync(secretFile(), 'utf8')).toBe(ADMIN_KEY);

  const entries = (await browser.tauri.execute(async ({ core }) => {
    const rid = await core.invoke('plugin:store|load', { path: 'settings.e2e.json', options: { autoSave: false } });
    return core.invoke('plugin:store|entries', { rid });
  })) as [string, unknown][];
  expect(JSON.stringify(entries)).not.toContain(ADMIN_KEY);
  expect(entries.map(([name]) => name).sort()).not.toContain('adminKey');

  const page = await browser.execute(() => document.body.innerHTML);
  expect(page).not.toContain(ADMIN_KEY);
  await expect($(KEY_FIELD)).toHaveValue('');
});
