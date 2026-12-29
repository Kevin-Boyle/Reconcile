/** A calendar date as YYYY-MM-DD. It has no time and no time zone. */
export type IsoDate = string;

const DAY_MS = 86_400_000;

function toTime(date: IsoDate): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RangeError(`Not a date: ${date}`);
  const time = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== date) {
    throw new RangeError(`Not a date: ${date}`);
  }
  return time;
}

function fromTime(time: number): IsoDate {
  return new Date(time).toISOString().slice(0, 10);
}

export function addDays(date: IsoDate, days: number): IsoDate {
  return fromTime(toTime(date) + days * DAY_MS);
}

/** Counts the days from one date to a later date. The first date is not counted. */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  return Math.round((toTime(to) - toTime(from)) / DAY_MS);
}

/** Counts the days in a period. The start and end dates both count. */
export function daysInclusive(start: IsoDate, end: IsoDate): number {
  return daysBetween(start, end) + 1;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function parts(date: IsoDate): { year: number; month: number; day: number } {
  toTime(date);
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return { year, month, day };
}

export function monthStart(date: IsoDate): IsoDate {
  return `${date.slice(0, 7)}-01`;
}

export function monthEnd(date: IsoDate): IsoDate {
  const { year, month } = parts(date);
  return `${date.slice(0, 7)}-${String(daysInMonth(year, month)).padStart(2, "0")}`;
}

/**
 * Adds months to a date. If the new month has no such day, the result is the
 * last day of that month. Always add to the original date and not to an
 * earlier result. This keeps January 31, February 28, March 31 correct.
 */
export function addMonths(date: IsoDate, months: number): IsoDate {
  const { year, month, day } = parts(date);
  const index = year * 12 + (month - 1) + months;
  const newYear = Math.floor(index / 12);
  const newMonth = (index % 12) + 1;
  const newDay = Math.min(day, daysInMonth(newYear, newMonth));
  return [
    String(newYear).padStart(4, "0"),
    String(newMonth).padStart(2, "0"),
    String(newDay).padStart(2, "0"),
  ].join("-");
}

export const maxDate = (a: IsoDate, b: IsoDate): IsoDate => (a > b ? a : b);
export const minDate = (a: IsoDate, b: IsoDate): IsoDate => (a < b ? a : b);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Example: Aug 12, or Aug 12, 2026. */
export function formatDate(date: IsoDate, options: { year?: boolean } = {}): string {
  const { year, month, day } = parts(date);
  const text = `${MONTHS[month - 1]} ${day}`;
  return options.year ? `${text}, ${year}` : text;
}

/** Example: Jul 1 to 13, or Jun 30 to Jul 2. */
export function formatPeriod(start: IsoDate, end: IsoDate): string {
  if (start === end) return formatDate(start);
  const last = start.slice(0, 7) === end.slice(0, 7) ? String(parts(end).day) : formatDate(end);
  return `${formatDate(start)} to ${last}`;
}
