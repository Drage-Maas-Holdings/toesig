import { workerApi } from '../../lib/worker';
import type { MonitorInput } from './form';
import type { ListMonitor } from '../dashboard/monitors';

// The writes to the Worker. The caller refreshes the dashboard afterwards.
export const createMonitor = (input: MonitorInput) => workerApi<ListMonitor>('POST', '/monitors', input);

export const updateMonitor = (id: number, patch: Partial<MonitorInput> | { paused: boolean }) =>
  workerApi<ListMonitor>('PATCH', `/monitors/${id}`, patch);

export const deleteMonitor = (id: number) => workerApi<null>('DELETE', `/monitors/${id}`);
