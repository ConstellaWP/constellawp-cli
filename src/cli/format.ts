const EMPTY = '—';

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60],
];

/** "3 hours ago", "in 30 days", "just now"; "—" without a date. */
export function relativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  const time = iso ? Date.parse(iso) : Number.NaN;

  if (Number.isNaN(time)) {
    return EMPTY;
  }

  const seconds = Math.round((time - now.getTime()) / 1000);

  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) {
      return relative.format(Math.trunc(seconds / size), unit);
    }
  }

  return 'just now';
}

/** "2026-11-24 03:12" in the local time zone; "—" without a date. */
export function dateTime(iso: string | null | undefined): string {
  const time = iso ? new Date(iso) : undefined;

  if (time === undefined || Number.isNaN(time.getTime())) {
    return EMPTY;
  }

  const pad = (value: number) => String(value).padStart(2, '0');

  return `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())} ${pad(time.getHours())}:${pad(time.getMinutes())}`;
}

/** "700 MB", "1.4 GB"; "—" when unknown. */
export function bytes(size: number | null | undefined): string {
  if (size === null || size === undefined || !Number.isFinite(size) || size < 0) {
    return EMPTY;
  }

  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = size;
  let unit = 0;

  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }

  const shown = unit === 0 || value >= 10 ? Math.round(value).toString() : value.toFixed(1);

  return `${shown} ${units[unit]}`;
}

/** "shop.example.com" for "https://shop.example.com/". */
export function address(url: string | null | undefined): string {
  if (!url) {
    return EMPTY;
  }

  return url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/+$/, '');
}

export function orEmpty(value: string | null | undefined): string {
  return value === null || value === undefined || value === '' ? EMPTY : value;
}
