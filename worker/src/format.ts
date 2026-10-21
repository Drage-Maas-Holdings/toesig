const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** South Africa is UTC+2 all year. */
const SAST_OFFSET_S = 2 * 3600;

const pad = (n: number) => String(n).padStart(2, '0');

const sastDate = (unixSeconds: number) => new Date((unixSeconds + SAST_OFFSET_S) * 1000);

/** A Unix time in SAST on a 24-hour clock, as `14:05`. */
export function sastTime(unixSeconds: number): string {
  const d = sastDate(unixSeconds);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** A Unix time in SAST with its date, as `20 October 2026 14:05`. */
export function sastDateTime(unixSeconds: number): string {
  const d = sastDate(unixSeconds);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${sastTime(unixSeconds)}`;
}

/** A length of time as `3 min`, `1 h 12 min` or `1 d 3 h`, dropping the seconds. */
export function formatDuration(seconds: number): string {
  const totalMinutes = Math.floor(seconds / 60);
  if (totalMinutes < 1) return '<1 min';
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`;
  return `${minutes} min`;
}
