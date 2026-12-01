/**
 * Reports "Within Limits" percentage.
 * A period with no shifts has no compliance rate, so it must not read 100%.
 */
export function formatWithinLimitsPercent(
  compliantShifts: number,
  totalShifts: number
): string {
  if (!Number.isFinite(totalShifts) || totalShifts <= 0) {
    return "—";
  }

  const compliant = Number.isFinite(compliantShifts)
    ? Math.max(0, compliantShifts)
    : 0;

  return `${Math.round((compliant / totalShifts) * 100)}%`;
}
