import { Given, Then, When } from '@wdio/cucumber-framework';
import { addMonitor, countMonitors } from '../support/worker';

const FORM = '[role="dialog"]';
const CONFIRM = '[role="alertdialog"]';

// The ids of the form's fields, as the Worker names them in its errors.
const FIELDS: Record<string, string> = { name: '#monitor-name', url: '#monitor-url', interval: '#monitor-interval' };
const ERRORS: Record<string, string> = {
  name: '#monitor-name-error',
  url: '#monitor-url-error',
  interval: '#monitor-interval-error',
};

const formButton = (name: string) => $(`//div[@role="dialog"]//button[normalize-space(.)="${name}"]`);
const confirmButton = (name: string) => $(`//div[@role="alertdialog"]//button[normalize-space(.)="${name}"]`);

Given('the Worker has {int} monitors', async (count: number) => {
  for (let i = 1; i <= count; i++) await addMonitor(`Monitor ${i}`);
});

When('I click {string}', async (name: string) => {
  const button = $(`//main//button[normalize-space(.)="${name}"]`);
  await button.waitForClickable({ timeout: 5_000 });
  await button.click();
});

When('I fill in the name {string}', async (value: string) => {
  await $(FIELDS.name).setValue(value);
});

When('I fill in the URL {string}', async (value: string) => {
  await $(FIELDS.url).setValue(value);
});

When('I fill in the interval {string}', async (value: string) => {
  await $(FIELDS.interval).setValue(value);
});

When('I add the tag {string} in {string}', async (name: string, colour: string) => {
  await $('#monitor-tag-name').setValue(name);
  await $(`${FORM} [role="group"][aria-label="Tag colour"] button[aria-label="${colour}"]`).click();
  await formButton('Add tag').click();
  await expect($(`${FORM} li`)).toHaveText(expect.stringContaining(name));
});

When('I save the monitor form', async () => {
  await formButton('Save').click();
});

When('I click the {string} button in the details', async (name: string) => {
  const button = $(`//*[@data-testid="monitor-detail"]//button[normalize-space(.)="${name}"]`);
  await button.waitForClickable({ timeout: 10_000 });
  await button.click();
});

When('I confirm the delete', async () => {
  await confirmButton('Delete').click();
});

When('I cancel the delete', async () => {
  await confirmButton('Cancel').click();
});

Then('the monitor form is open and the interval is {string}', async (interval: string) => {
  await $(FORM).waitForDisplayed({ timeout: 5_000 });
  await expect($(FORM)).toHaveText(expect.stringContaining('Add New Monitor'));
  await expect($(FIELDS.interval)).toHaveValue(interval);
  await expect($(FIELDS.name)).toHaveValue('');
});

Then('the monitor form is open with the name {string} and the URL {string}', async (name: string, url: string) => {
  await $(FORM).waitForDisplayed({ timeout: 5_000 });
  await expect($(FORM)).toHaveText(expect.stringContaining('Edit monitor'));
  await expect($(FIELDS.name)).toHaveValue(name);
  await expect($(FIELDS.url)).toHaveValue(url);
});

Then('the monitor form closes', async () => {
  await $(FORM).waitForExist({ reverse: true, timeout: 10_000, timeoutMsg: 'The monitor form did not close' });
});

Then('the monitor form is still open', async () => {
  await expect($(FORM)).toBeDisplayed();
});

// The message sits under its own field, linked to it for screen readers.
Then('the {string} field shows {string}', async (field: string, message: string) => {
  await expect($(ERRORS[field])).toHaveText(message);
  await expect($(FIELDS[field])).toHaveAttribute('aria-describedby', ERRORS[field].slice(1));
  await expect($(FIELDS[field])).toHaveAttribute('aria-invalid', 'true');
});

Then('the monitor form shows {string}', async (message: string) => {
  await expect($(`${FORM} [role="alert"]`)).toHaveText(message);
});

Then('{string} has the tag {string}', async (name: string, tag: string) => {
  const names = await browser.execute(
    (wanted) => {
      for (const row of document.querySelectorAll('[data-testid="monitor-row"]')) {
        if (row.querySelector('[data-testid="monitor-name"]')?.textContent?.trim() === wanted) {
          return [...row.querySelectorAll('span.rounded-full')].map((chip) => chip.textContent!.trim());
        }
      }
      return [];
    },
    name,
  );
  expect(names).toContain(tag);
});

Then('a confirmation asks to delete {string}', async (name: string) => {
  const dialog = $(CONFIRM);
  await dialog.waitForDisplayed({ timeout: 5_000 });
  await expect(dialog).toHaveText(expect.stringContaining(`Delete "${name}"?`));
});

Then('the Worker holds {int} monitors', async (count: number) => {
  expect(await countMonitors()).toBe(count);
});
