import { Then, When } from '@wdio/cucumber-framework';
import { headerButton, MAIN_NAV } from './helpers';

Then('the header shows the logo {string} and the buttons {string}', async (name: string, list: string) => {
  await expect($('[data-testid="logo"]')).toHaveText(name);
  const buttons = await browser.execute(
    (nav) => [...document.querySelectorAll(`${nav} button`)].map((b) => b.textContent?.trim()),
    MAIN_NAV,
  );
  expect(buttons).toEqual(list.split(', '));
});

Then('the {string} button is disabled', async (name: string) => {
  await expect(headerButton(name)).toBeDisabled();
});

// The click goes through the page, because WebDriver refuses to click a disabled button.
When('I click the {string} button', async (name: string) => {
  const button = await headerButton(name);
  await browser.execute((el) => (el as unknown as HTMLElement).click(), button);
});

Then('the Dashboard button is not the current page', async () => {
  await expect(headerButton('Dashboard')).not.toHaveAttribute('aria-current', 'page');
  await expect(headerButton('Settings')).toHaveAttribute('aria-current', 'page');
});
