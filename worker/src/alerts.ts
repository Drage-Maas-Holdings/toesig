import type { CheckOutcome } from './checks';
import { formatDuration, formatSast } from './format';
import { type Push, sendPush } from './ntfy';

/** The push a check calls for, or null when its transition needs none. */
export function alertFor({ monitor, result, transition }: CheckOutcome): Push | null {
  const { push } = transition;
  if (!push) return null;

  if (push.type === 'down') {
    return {
      title: `${monitor.name} is down`,
      priority: 'high',
      tags: 'rotating_light',
      body: [`URL: ${monitor.url}`, `Reason: ${result.reason}`, `First failed: ${formatSast(push.since, true)}`].join('\n'),
    };
  }
  return {
    title: `${monitor.name} is up`,
    priority: 'default',
    tags: 'white_check_mark',
    body: [`URL: ${monitor.url}`, `Was down for: ${formatDuration(push.downSeconds)}`].join('\n'),
  };
}

export async function sendAlerts(env: Cloudflare.Env, outcomes: CheckOutcome[]): Promise<void> {
  const pushes = outcomes.map(alertFor).filter((push): push is Push => push !== null);
  await Promise.all(pushes.map((push) => sendPush(env, push)));
}
