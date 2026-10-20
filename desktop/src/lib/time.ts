const SAST_OFFSET_S = 2 * 3600;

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

const two = (n: number) => String(n).padStart(2, '0');

// SAST is UTC+2 all year. Shifting the instant by two hours and reading the UTC fields gives
// SAST on any machine, whatever its own time zone.
const sast = (unixSeconds: number) => new Date((unixSeconds + SAST_OFFSET_S) * 1000);

/** A Unix second as `14:05`, in SAST. */
export const sastTime = (unixSeconds: number): string => {
  const d = sast(unixSeconds);
  return `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`;
};

/** A Unix second as `20 October 2026 14:05`, in SAST. */
export const sastDateTime = (unixSeconds: number): string => {
  const d = sast(unixSeconds);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${sastTime(unixSeconds)}`;
};
