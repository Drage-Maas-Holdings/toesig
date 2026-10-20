import { call } from './platform';
import { settings } from './settings.svelte';

export type KeyStatus = { saved: boolean };

// Whether an admin API key is saved. The key itself never comes back.
export const keyStatus = () => call<KeyStatus>('key_status');

export const saveKey = (key: string) => call('save_key', { key });

// Sends a request to the Worker at `baseUrl`. The backend adds the saved key, so
// the key never reaches the page.
export const api = <T = unknown>(baseUrl: string, method: string, path: string, body?: unknown) =>
  call<T>('api', { baseUrl, method, path, body });

// The same, for the Worker address saved in the settings.
export const workerApi = <T = unknown>(method: string, path: string, body?: unknown) =>
  api<T>(settings.workerUrl, method, path, body);
