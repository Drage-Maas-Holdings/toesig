import { errorMessage } from '../../lib/errors';
import { workerApi } from '../../lib/worker';
import { deleteMonitor, updateMonitor } from '../monitors/api';
import { filterMonitors, type DetailMonitor, type ListMonitor } from './monitors';

// Fixed at 30 seconds for now (reports/notes.txt).
export const REFRESH_MS = 30_000;

// Lives in memory, so the list is still there when the person returns from Settings.
let monitors = $state<ListMonitor[]>([]);
// False until the Worker has answered once, so "no monitors yet" is not shown while loading.
let loaded = $state(false);
let selectedId = $state<number | null>(null);
let detail = $state<DetailMonitor | null>(null);
// When the details arrived, in Unix seconds. The chart's 24 hours end here.
let detailAt = $state(0);
let search = $state('');
let error = $state('');

const unixNow = () => Math.floor(Date.now() / 1000);

async function loadDetail(id: number) {
  const result = await workerApi<DetailMonitor>('GET', `/monitors/${id}`);
  // The person chose another monitor, or the monitor left the list, while this was loading.
  if (selectedId !== id) return;
  detail = result;
  detailAt = unixNow();
}

/** Loads the list and the selected monitor's details. A failure keeps what is on screen. */
async function refresh() {
  try {
    const answer = await workerApi<{ monitors: ListMonitor[] }>('GET', '/monitors');
    monitors = answer.monitors;
    loaded = true;
    if (selectedId !== null && !monitors.some((m) => m.id === selectedId)) {
      selectedId = null;
      detail = null;
    }
    if (selectedId !== null) await loadDetail(selectedId);
    error = '';
  } catch (e) {
    error = errorMessage(e);
  }
}

async function select(id: number) {
  selectedId = id;
  if (detail?.id !== id) detail = null;
  try {
    await loadDetail(id);
    error = '';
  } catch (e) {
    error = errorMessage(e);
  }
}

/** Sends a change to the Worker and then refreshes at once, rather than waiting for the timer. */
async function change(write: () => Promise<unknown>) {
  try {
    await write();
  } catch (e) {
    error = errorMessage(e);
    return;
  }
  await refresh();
}

export const dashboard = {
  get monitors() {
    return monitors;
  },
  get loaded() {
    return loaded;
  },
  get selectedId() {
    return selectedId;
  },
  get detail() {
    return detail;
  },
  get detailAt() {
    return detailAt;
  },
  get error() {
    return error;
  },
  get search() {
    return search;
  },
  set search(value: string) {
    search = value;
  },
  // The monitors the search leaves in the list.
  get visible() {
    return filterMonitors(monitors, search);
  },

  refresh,
  select,
  setPaused: (id: number, paused: boolean) => change(() => updateMonitor(id, { paused })),
  remove: (id: number) => change(() => deleteMonitor(id)),

  /** Refreshes now and then every 30 seconds. Returns the function that stops it. */
  start(): () => void {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  },

  /** Forgets everything. The tests start each case from here. */
  reset() {
    monitors = [];
    loaded = false;
    selectedId = null;
    detail = null;
    detailAt = 0;
    search = '';
    error = '';
  },
};
