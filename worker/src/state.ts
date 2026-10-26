import type { Status } from './monitors';

/** A monitor goes down after this many failed checks in a row. */
export const DOWN_AFTER = 2;

export interface CheckState {
  status: Status;
  fail_streak: number;
  first_fail_at: number | null;
}

export type Push =
  | { type: 'down'; since: number }
  | { type: 'recovery'; downSeconds: number };

export interface Transition extends CheckState {
  /** The push this check calls for, if any. Times are Unix seconds. */
  push: Push | null;
}

/** Works out a monitor's state after one more check. Pure, so the cron and the tests share it. */
export function nextState(state: CheckState, ok: boolean, now: number): Transition {
  if (ok) {
    const push: Push | null =
      state.status === 'down' ? { type: 'recovery', downSeconds: now - (state.first_fail_at ?? now) } : null;
    return { status: 'up', fail_streak: 0, first_fail_at: null, push };
  }

  const fail_streak = state.fail_streak + 1;
  const first_fail_at = state.fail_streak === 0 ? now : (state.first_fail_at ?? now);
  if (fail_streak >= DOWN_AFTER && state.status !== 'down') {
    return { status: 'down', fail_streak, first_fail_at, push: { type: 'down', since: first_fail_at } };
  }
  return { status: state.status, fail_streak, first_fail_at, push: null };
}
