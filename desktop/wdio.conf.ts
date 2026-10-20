import '@wdio/tauri-service';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { APP_BINARY, RELAUNCHED_PIDS } from './features/step-definitions/app';
import { startTestEnvironment, stopTestEnvironment } from './features/support/environment';

// A wdio build keeps its secret file under this folder, and the local Worker keeps its
// database there, so a run never touches the real key or a real Worker. onPrepare creates
// it in the launcher process, and the workers and the apps they start inherit
// TOESIG_E2E_DIR.
let e2eDir: string | undefined;

// Stops the apps that scenarios relaunched after closing or restarting the
// one the service started.
function stopRelaunchedApps() {
  if (!existsSync(RELAUNCHED_PIDS)) return;
  for (const pid of readFileSync(RELAUNCHED_PIDS, 'utf8').split('\n').filter(Boolean)) {
    try {
      process.kill(Number(pid));
    } catch {
      // Already gone.
    }
  }
  rmSync(RELAUNCHED_PIDS);
}

// The service reads `tauri:options` at runtime. It is absent from the base
// config capability type, so the cast crosses that gap.
const capabilities = [
  {
    browserName: 'tauri',
    'tauri:options': {
      application: APP_BINARY,
    },
  },
] as unknown as WebdriverIO.Capabilities[];

export const config: WebdriverIO.Config = {
  runner: 'local',
  specs: ['./features/**/*.feature'],
  maxInstances: 1,
  capabilities,
  services: ['@wdio/tauri-service'],
  framework: 'cucumber',
  cucumberOpts: {
    require: ['./features/step-definitions/*.ts'],
    timeout: 30_000,
  },
  reporters: ['spec'],
  logLevel: 'warn',
  async onPrepare() {
    stopRelaunchedApps();
    e2eDir = mkdtempSync(join(tmpdir(), 'toesig-e2e-'));
    process.env.TOESIG_E2E_DIR = e2eDir;
    await startTestEnvironment(e2eDir);
  },
  // The apps stop first, so none of them writes into the folder while it goes.
  async onComplete() {
    stopRelaunchedApps();
    await stopTestEnvironment();
    if (e2eDir) rmSync(e2eDir, { recursive: true, force: true });
  },
};
