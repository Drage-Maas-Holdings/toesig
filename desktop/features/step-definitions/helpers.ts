import { join } from 'node:path';

// The end-to-end build keeps the key in a file instead of the system keyring.
export const secretFile = () => join(process.env.TOESIG_E2E_DIR!, 'data', 'admin-api-key.secret');

export const MAIN_NAV = 'nav[aria-label="Main"]';
export const SETTINGS_PAGE = '[data-testid="settings-page"]';
export const DASHBOARD_PAGE = '[data-testid="dashboard-page"]';

// The header button with this text.
export const headerButton = (name: string) => $(`//nav[@aria-label="Main"]//button[normalize-space(.)="${name}"]`);

// Opens a screen from the header. The outgoing screen fades out over the
// incoming one, so this waits until only one page is left.
export async function openScreen(name: 'Dashboard' | 'Settings') {
  const page = name === 'Settings' ? SETTINGS_PAGE : DASHBOARD_PAGE;
  await headerButton(name).click();
  await onlyScreen(page);
}

// Waits until the page is the only screen in the document.
export async function onlyScreen(page: string) {
  await browser.waitUntil(
    () =>
      browser.execute(
        (wanted) =>
          document.querySelectorAll('[data-testid$="-page"]').length === 1 && document.querySelector(wanted) !== null,
        page,
      ),
    { timeout: 5_000, interval: 50, timeoutMsg: `${page} was not the only screen after 5 s` },
  );
}

// Resolves a CSS colour expression, such as var(--accent-bg), to the rgb()
// string the webview computes for it.
export async function resolveColour(expression: string): Promise<string> {
  return browser.execute((value) => {
    const probe = document.createElement('span');
    probe.style.color = value;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, expression);
}

// Waits until no CSS or Web Animations are running, so layout checks don't
// measure a screen halfway through its slide.
export async function settle() {
  await browser.waitUntil(() => browser.execute(() => document.getAnimations().length === 0), {
    timeout: 5_000,
    timeoutMsg: 'Animations were still running after 5 s',
  });
}

// Calls a backend command through the real app, the way the screens do.
export async function backend<T = unknown>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  return (await browser.tauri.execute(
    async ({ core }, cmd, cmdArgs) => core.invoke(cmd, cmdArgs),
    command,
    args,
  )) as T;
}

export async function typeInto(selector: ReturnType<typeof $>, value: string) {
  const element = await selector;
  await element.waitForDisplayed({ timeout: 5_000 });
  await element.click();
  await element.setValue(value);
}
