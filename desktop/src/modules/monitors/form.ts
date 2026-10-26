import type { Tag } from '../dashboard/monitors';

export const MIN_INTERVAL_S = 60;
export const MAX_INTERVAL_S = 86_400;
export const DEFAULT_INTERVAL = String(MIN_INTERVAL_S);

// What the form holds. The interval is text, because that is what the field holds.
export interface FormValues {
  name: string;
  url: string;
  interval: string;
  tags: Tag[];
}

export interface MonitorInput {
  name: string;
  url: string;
  interval_s: number;
  tags: Tag[];
}

// The names the Worker uses for the fields it reports an error against.
export type Field = 'name' | 'url' | 'interval_s' | 'tags';
export type FormErrors = Partial<Record<Field, string>>;

// The same sentences as the Worker's, so a check here and one there read alike.
const NAME_ERROR = 'Enter a name of 1 to 60 characters.';
const URL_ERROR = 'Enter a URL that starts with http:// or https://.';
const INTERVAL_ERROR = `Enter a whole number of seconds from ${MIN_INTERVAL_S} to ${MAX_INTERVAL_S}.`;
const TAG_ERROR = 'Give each tag a name of 1 to 24 characters and a colour from the list.';

const validUrl = (url: string) => {
  if (!/^https?:\/\//i.test(url)) return false;
  try {
    new URL(url);
    return true;
  } catch {
    return false;
  }
};

/** The message to show for a tag name, or null when it is fine. The colour always comes from the palette. */
export const tagError = (name: string): string | null => (name.trim().length >= 1 && name.trim().length <= 24 ? null : TAG_ERROR);

/** Every problem with the values, and the input to send when there are none. */
export function validateForm(values: FormValues): { errors: FormErrors; input: MonitorInput | null } {
  const errors: FormErrors = {};
  const name = values.name.trim();
  const url = values.url.trim();
  const interval = values.interval.trim();

  if (name.length < 1 || name.length > 60) errors.name = NAME_ERROR;
  if (!validUrl(url)) errors.url = URL_ERROR;
  const seconds = /^\d+$/.test(interval) ? Number(interval) : NaN;
  if (!(seconds >= MIN_INTERVAL_S && seconds <= MAX_INTERVAL_S)) errors.interval_s = INTERVAL_ERROR;

  if (Object.keys(errors).length > 0) return { errors, input: null };
  return { errors, input: { name, url, interval_s: seconds, tags: values.tags.map((t) => ({ ...t })) } };
}

const sameTags = (a: Tag[], b: Tag[]) => a.length === b.length && a.every((tag, i) => tag.name === b[i].name && tag.colour === b[i].colour);

/** What to send to change `original` into `input`. The URL is left out when it is the same, because a changed URL resets the status. */
export function changedFields(original: MonitorInput, input: MonitorInput): Partial<MonitorInput> {
  const patch: Partial<MonitorInput> = {};
  if (input.name !== original.name) patch.name = input.name;
  if (input.url !== original.url) patch.url = input.url;
  if (input.interval_s !== original.interval_s) patch.interval_s = input.interval_s;
  if (!sameTags(input.tags, original.tags)) patch.tags = input.tags;
  return patch;
}
