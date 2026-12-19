import { formatHoursMinutes } from "./duration-format";

/** Unicode spaces that older Excel builds treat as a broken time token. */
const UNICODE_SPACES = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g;

export function toAsciiSpaces(value: string): string {
  return value.replace(UNICODE_SPACES, " ");
}

export type ExportLocation = {
  latitude?: number;
  longitude?: number;
  displayName?: string;
};

export type ExportBreak = {
  startTime?: string;
  endTime?: string;
  durationSeconds?: number;
};

export function formatExportLocation(
  location: ExportLocation | null | undefined
): string {
  if (!location || typeof location !== "object") return "";

  const name =
    typeof location.displayName === "string" ? location.displayName.trim() : "";
  if (name) return toAsciiSpaces(name);

  const latitude = Number(location.latitude);
  const longitude = Number(location.longitude);
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
    return `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
  }

  return "";
}

export function formatExportLocationPair(
  start: ExportLocation | null | undefined,
  end: ExportLocation | null | undefined
): string {
  const startText = formatExportLocation(start);
  const endText = formatExportLocation(end);

  if (startText && endText) {
    return startText === endText ? startText : `${startText} to ${endText}`;
  }

  return startText || endText || "—";
}

export function formatOdometerPair(start: unknown, end: unknown): string {
  const startText = formatOdometerReading(start);
  const endText = formatOdometerReading(end);

  if (startText && endText) return `${startText} to ${endText}`;
  if (startText) return `${startText} to —`;
  if (endText) return `— to ${endText}`;
  return "—";
}

export function formatBreakDetails(
  breaks: ExportBreak[] | null | undefined,
  formatTime: (iso: string) => string
): string {
  if (!Array.isArray(breaks) || breaks.length === 0) return "—";

  return breaks
    .map((entry) => {
      const duration = formatHoursMinutes(
        Math.max(0, Number(entry?.durationSeconds) || 0)
      );
      const start = entry?.startTime
        ? toAsciiSpaces(formatTime(entry.startTime))
        : "";
      const end = entry?.endTime ? toAsciiSpaces(formatTime(entry.endTime)) : "";

      if (start && end) return `${start}-${end} (${duration})`;
      return duration;
    })
    .join("; ");
}

function formatOdometerReading(value: unknown): string {
  if (value === undefined || value === null || value === "") return "";
  const parsed = Number(value);
  return Number.isFinite(parsed) ? String(parsed) : "";
}
