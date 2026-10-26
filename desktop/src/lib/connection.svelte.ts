import { errorMessage } from './errors';
import { settings } from './settings.svelte';
import { keyStatus } from './worker';

// `null` until the backend has said whether a key is saved.
let keySaved = $state<boolean | null>(null);
let error = $state('');

export const connection = {
  get keySaved() {
    return keySaved;
  },
  // Why the key status could not be read, such as a locked keyring.
  get error() {
    return error;
  },
  // True when both a Worker URL and a key are saved. It does not say the Worker accepts them.
  get configured() {
    return settings.workerUrl !== '' && keySaved === true;
  },

  async load() {
    error = '';
    try {
      keySaved = (await keyStatus()).saved;
    } catch (e) {
      keySaved = null;
      error = errorMessage(e);
    }
  },

  markKeySaved() {
    keySaved = true;
    error = '';
  },
};
