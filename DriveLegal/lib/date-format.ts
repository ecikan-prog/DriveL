/**
 * Profile display for a licence expiry. Accepts ISO dates, ISO timestamps,
 * New Zealand day/month/year strings, and unix timestamps. Empty or
 * unparseable values render as an em dash — never "Invalid Date".
 */
const EMPTY = "—";

type CalendarDate = {
  year: number;
  month: number;
  day: number;
};

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function isRealCalendarDate(year: number, month: number, day: number): boolean {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1900 ||
    year > 2200 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }

  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

function formatCalendarDate(date: CalendarDate): string {
  return `${pad(date.day)}/${pad(date.month)}/${date.year}`;
}

function calendarFromInstant(value: number): CalendarDate | null {
  if (!Number.isFinite(value)) return null;

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;

  const parts = new Intl.DateTimeFormat("en-NZ", {
    timeZone: "Pacific/Auckland",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const year = Number(parts.find((part) => part.type === "year")?.value);
  const month = Number(parts.find((part) => part.type === "month")?.value);
  const day = Number(parts.find((part) => part.type === "day")?.value);

  if (!isRealCalendarDate(year, month, day)) return null;
  return { year, month, day };
}

function calendarFromTimestamp(value: number): CalendarDate | null {
  const abs = Math.abs(value);
  const millis = abs >= 1e12 ? value : abs >= 1e9 ? value * 1000 : NaN;
  return calendarFromInstant(millis);
}

function parseCalendarDate(value: unknown): CalendarDate | null {
  if (value == null) return null;

  if (value instanceof Date) {
    return calendarFromInstant(value.getTime());
  }

  if (typeof value === "number") {
    return calendarFromTimestamp(value);
  }

  if (typeof value !== "string") return null;

  const trimmed = value.trim();
  if (
    trimmed === "" ||
    trimmed.toLowerCase() === "invalid date" ||
    trimmed.toLowerCase() === "null" ||
    trimmed.toLowerCase() === "undefined"
  ) {
    return null;
  }

  if (/^\d{10,13}$/.test(trimmed)) {
    return calendarFromTimestamp(Number(trimmed));
  }

  const iso = /^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})(?:[T\s].*)?$/.exec(
    trimmed
  );
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    return isRealCalendarDate(year, month, day) ? { year, month, day } : null;
  }

  const nz = /^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})(?:[T\s].*)?$/.exec(
    trimmed
  );
  if (nz) {
    const day = Number(nz[1]);
    const month = Number(nz[2]);
    const year = Number(nz[3]);
    return isRealCalendarDate(year, month, day) ? { year, month, day } : null;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return calendarFromInstant(parsed.getTime());
}

export function formatLicenceExpiry(value: unknown): string {
  const date = parseCalendarDate(value);
  return date ? formatCalendarDate(date) : EMPTY;
}
