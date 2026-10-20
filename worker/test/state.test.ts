import { describe, expect, it } from 'vitest';
import { nextState, type CheckState } from '../src/state';

const fresh: CheckState = { status: 'pending', fail_streak: 0, first_fail_at: null };
const up: CheckState = { status: 'up', fail_streak: 0, first_fail_at: null };

describe('nextState', () => {
  it('sets up on a success and sends no push', () => {
    expect(nextState(fresh, true, 1000)).toEqual({ status: 'up', fail_streak: 0, first_fail_at: null, push: null });
    expect(nextState(up, true, 1000)).toEqual({ status: 'up', fail_streak: 0, first_fail_at: null, push: null });
  });

  it('counts the first failure without going down', () => {
    expect(nextState(up, false, 1000)).toEqual({ status: 'up', fail_streak: 1, first_fail_at: 1000, push: null });
  });

  it('keeps a pending monitor pending after one failure', () => {
    expect(nextState(fresh, false, 1000)).toMatchObject({ status: 'pending', fail_streak: 1, first_fail_at: 1000, push: null });
  });

  it('goes down on the second failure in a row and asks for the down push', () => {
    const first = nextState(up, false, 1000);
    expect(nextState(first, false, 1060)).toEqual({
      status: 'down',
      fail_streak: 2,
      first_fail_at: 1000,
      push: { type: 'down', since: 1000 },
    });
  });

  it('sends nothing on a third failure while down', () => {
    const down: CheckState = { status: 'down', fail_streak: 2, first_fail_at: 1000 };
    expect(nextState(down, false, 1120)).toEqual({ status: 'down', fail_streak: 3, first_fail_at: 1000, push: null });
  });

  it('recovers on the first success after down and says how long it was down', () => {
    const down: CheckState = { status: 'down', fail_streak: 5, first_fail_at: 1000 };
    expect(nextState(down, true, 1300)).toEqual({
      status: 'up',
      fail_streak: 0,
      first_fail_at: null,
      push: { type: 'recovery', downSeconds: 300 },
    });
  });

  it('sends no push when one failure is followed by a success', () => {
    const once = nextState(up, false, 1000);
    expect(nextState(once, true, 1060)).toEqual({ status: 'up', fail_streak: 0, first_fail_at: null, push: null });
  });

  it('starts a fresh streak after a recovery', () => {
    const down: CheckState = { status: 'down', fail_streak: 2, first_fail_at: 1000 };
    const recovered = nextState(down, true, 1100);
    const again = nextState(recovered, false, 1160);
    expect(again).toMatchObject({ status: 'up', fail_streak: 1, first_fail_at: 1160, push: null });
  });
});
