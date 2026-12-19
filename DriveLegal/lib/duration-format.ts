/**
 * Display-only duration formatting shared by the driver UI, CSV export,
 * and PDF/Excel export.
 *
 * Partial minutes are dropped (not rounded up) so every surface prints the
 * same completed-minute figure. Stored shift timestamps and NZTA compliance
 * evaluations are not derived from this string.
 */
export function formatHoursMinutes(seconds: number): string {
  const numeric = typeof seconds === "number" ? seconds : Number(seconds);
  const safeSeconds = Math.max(
    0,
    Math.floor(Number.isFinite(numeric) ? numeric : 0)
  );
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);

  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}
