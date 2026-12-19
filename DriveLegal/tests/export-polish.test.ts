import { describe, expect, it } from "vitest";
import zlib from "node:zlib";

import { formatLicenceExpiry } from "../lib/date-format";
import { formatHoursMinutes } from "../lib/duration-format";
import {
  formatBreakDetails,
  formatExportLocation,
  formatExportLocationPair,
  toAsciiSpaces,
} from "../lib/export-text";
import { formatWithinLimitsPercent } from "../lib/report-summary";
import {
  formatHoursMinutes as uiFormatHoursMinutes,
  logsToCSV,
  type DailyLog,
} from "../lib/logbook-storage";
import {
  REPORT_FOOTER,
  TSL_NUMBER_LABEL,
  buildLogbookCsv,
  buildLogbookPdf,
  buildShiftDetailLine,
  layoutReportColumns,
  normalizeReportLog,
} from "../server/logbook-report";

const PARTIAL_DRIVING_SECONDS = 4 * 3600 + 21 * 60 + 40;
const PARTIAL_WORK_SECONDS = 12 * 3600 + 37 * 60 + 50;

function sampleLog(overrides: Partial<DailyLog> = {}): DailyLog {
  return {
    id: "log-1",
    userId: "user-1",
    date: "2026-09-07",
    driverType: "goods",
    vehicleType: "Bus",
    vehicleRegistration: "QTN987",
    complianceStatus: "compliant",
    complianceReason: "Within NZTA work-time limits",
    startTime: "2026-09-06T16:42:40.000Z",
    endTime: "2026-09-06T21:52:00.000Z",
    totalDrivingSeconds: PARTIAL_DRIVING_SECONDS,
    totalWorkSeconds: PARTIAL_DRIVING_SECONDS,
    breaks: [
      {
        startTime: "2026-09-06T18:00:00.000Z",
        endTime: "2026-09-06T18:47:00.000Z",
        durationSeconds: 47 * 60,
      },
    ],
    events: [],
    startOdometer: 150000,
    endOdometer: 150150,
    distanceKm: 150,
    startLocation: {
      latitude: -45.0312,
      longitude: 168.6626,
      displayName: "Frankton, Queenstown",
    },
    endLocation: {
      latitude: -44.6681,
      longitude: 169.3139,
      displayName: "Cromwell",
    },
    ...overrides,
  };
}

function inflatePdf(buffer: Buffer): string {
  const latin = buffer.toString("latin1");
  const chunks: string[] = [];
  const marker = /<<[^>]*\/Length\s+(\d+)[^>]*>>\s*stream\r?\n/g;
  let match: RegExpExecArray | null;

  while ((match = marker.exec(latin))) {
    if (/\/Subtype\s*\/Image/.test(match[0])) continue;

    const length = Number(match[1]);
    const start = match.index + match[0].length;
    const raw = Buffer.from(latin.slice(start, start + length), "latin1");
    const data = /\/Filter\s*\/FlateDecode/.test(match[0])
      ? zlib.inflateSync(raw)
      : raw;
    chunks.push(data.toString("latin1"));
  }

  return chunks.join("\n");
}

function pdfLiterals(content: string): string {
  const parts: string[] = [];
  const hexStrings = /<([0-9A-Fa-f\s]+)>/g;
  let match: RegExpExecArray | null;

  while ((match = hexStrings.exec(content))) {
    const raw = match[1].replace(/\s+/g, "");
    if (raw.length < 2 || raw.length % 2 !== 0) continue;

    let text = "";
    for (let index = 0; index < raw.length; index += 2) {
      text += String.fromCharCode(parseInt(raw.slice(index, index + 2), 16));
    }
    parts.push(text);
  }

  return parts.join("");
}

function footerOriginX(content: string): number | null {
  const snippet = "54686973207265706f72";
  const index = content.toLowerCase().indexOf(snippet);
  if (index < 0) return null;
  const before = content.slice(0, index);
  const matrices = [...before.matchAll(/1 0 0 1 ([\d.-]+) ([\d.-]+) Tm/g)];
  const last = matrices[matrices.length - 1];
  return last ? Number(last[1]) : null;
}

describe("formatLicenceExpiry", () => {
  it("formats ISO dates and datetimes as NZ day/month/year", () => {
    expect(formatLicenceExpiry("2026-12-01")).toBe("01/12/2026");
    expect(formatLicenceExpiry("2026-12-01T00:00:00.000Z")).toBe("01/12/2026");
    expect(formatLicenceExpiry("2026/12/01")).toBe("01/12/2026");
  });

  it("formats New Zealand day-first dates", () => {
    expect(formatLicenceExpiry("01/12/2026")).toBe("01/12/2026");
    expect(formatLicenceExpiry("1/2/2026")).toBe("01/02/2026");
    expect(formatLicenceExpiry("01-12-2026")).toBe("01/12/2026");
  });

  it("formats unix timestamps in New Zealand local date", () => {
    const noonUtc = Date.UTC(2026, 11, 1, 0, 0, 0);
    expect(formatLicenceExpiry(noonUtc)).toBe("01/12/2026");
    expect(formatLicenceExpiry(String(Math.floor(noonUtc / 1000)))).toBe(
      "01/12/2026"
    );
  });

  it("falls back to an em dash for empty or unparseable values", () => {
    expect(formatLicenceExpiry("")).toBe("—");
    expect(formatLicenceExpiry("   ")).toBe("—");
    expect(formatLicenceExpiry(null)).toBe("—");
    expect(formatLicenceExpiry(undefined)).toBe("—");
    expect(formatLicenceExpiry("not-a-date")).toBe("—");
    expect(formatLicenceExpiry("Invalid Date")).toBe("—");
    expect(formatLicenceExpiry("31/02/2026")).toBe("—");
    expect(formatLicenceExpiry("2026-13-01")).toBe("—");
  });
});

describe("formatWithinLimitsPercent", () => {
  it("does not report 100% when there are no shifts", () => {
    expect(formatWithinLimitsPercent(0, 0)).toBe("—");
    expect(formatWithinLimitsPercent(4, 0)).toBe("—");
  });

  it("reports the rounded compliance rate when shifts exist", () => {
    expect(formatWithinLimitsPercent(4, 4)).toBe("100%");
    expect(formatWithinLimitsPercent(1, 3)).toBe("33%");
    expect(formatWithinLimitsPercent(0, 2)).toBe("0%");
  });
});

describe("duration formatting", () => {
  it("uses completed minutes in the UI helper and the shared helper", () => {
    expect(formatHoursMinutes(PARTIAL_DRIVING_SECONDS)).toBe("4h 21m");
    expect(formatHoursMinutes(PARTIAL_WORK_SECONDS)).toBe("12h 37m");
    expect(formatHoursMinutes(9 * 3600 + 36 * 60 + 45)).toBe("9h 36m");
    expect(formatHoursMinutes(10 * 3600 + 43 * 60)).toBe("10h 43m");
    expect(uiFormatHoursMinutes(PARTIAL_DRIVING_SECONDS)).toBe(
      formatHoursMinutes(PARTIAL_DRIVING_SECONDS)
    );
    expect(uiFormatHoursMinutes(3600)).toBe("1h");
    expect(formatHoursMinutes(0)).toBe("0m");
  });
});

describe("CSV export polish", () => {
  it("normalises narrow no-break spaces to ASCII spaces", () => {
    expect(toAsciiSpaces("4:42\u202fAM")).toBe("4:42 AM");
    expect(toAsciiSpaces("4:42\u00A0AM")).toBe("4:42 AM");

    const csv = logsToCSV(
      [sampleLog()],
      "Drive\u202fLegal",
      "DA12309"
    );

    expect(csv).not.toContain("\u202f");
    expect(csv).not.toContain("\u00A0");
    expect(csv).toContain("Drive Legal");
    expect(csv).toContain("4h 21m");
    expect(csv).not.toContain("4h 22m");
  });

  it("includes stored GPS, odometer context, and break details", () => {
    const csv = logsToCSV([sampleLog()], "Drive Legal", "DA12309");

    expect(csv).toContain("Start Location");
    expect(csv).toContain("End Location");
    expect(csv).toContain("Break Details");
    expect(csv).toContain("Frankton, Queenstown");
    expect(csv).toContain("Cromwell");
    expect(csv).toContain("150000");
    expect(csv).toContain("150150");
    expect(csv).toContain("(47m)");
  });

  it("falls back to coordinates when a location has no display name", () => {
    expect(
      formatExportLocation({
        latitude: -45.0312,
        longitude: 168.6626,
      })
    ).toBe("-45.03120, 168.66260");
    expect(formatExportLocation(undefined)).toBe("");
    expect(formatExportLocationPair(undefined, undefined)).toBe("—");
  });
});

describe("PDF and server CSV export", () => {
  const generatedAt = new Date("2026-12-01T06:42:48.000Z");

  it("labels the transport service licence as TSL and shares duration text", () => {
    const csv = buildLogbookCsv({
      logs: [sampleLog()],
      driverName: "Drive\u202fLegal",
      licenceNumber: "DA12309",
      tclNumber: "0342026",
      generatedAt,
    });

    expect(csv).toContain(TSL_NUMBER_LABEL);
    expect(csv).not.toContain("TCL number");
    expect(csv).toContain("0342026");
    expect(csv).not.toContain("\u202f");
    expect(csv).toContain("4h 21m");
    expect(csv).not.toContain("4h 22m");
    expect(csv).toContain("Frankton, Queenstown");
    expect(csv).toContain("Start Odometer");
    expect(csv).toContain("Break Details");
  });

  it("keeps the reason, GPS, odometer, and footer readable", async () => {
    const second = sampleLog({
      id: "log-2",
      date: "2026-09-06",
      driverType: "large_passenger",
      complianceStatus: "breach",
      complianceReason: "Continuous work limit exceeded",
      totalDrivingSeconds: PARTIAL_WORK_SECONDS,
      totalWorkSeconds: PARTIAL_WORK_SECONDS,
    });

    const pdf = await buildLogbookPdf({
      logs: [sampleLog(), second],
      driverName: "Drive Legal",
      licenceNumber: "DA12309",
      tslNumber: "",
      generatedAt,
    });
    const stream = inflatePdf(pdf);
    const text = pdfLiterals(stream);

    expect(text).toContain("TSL number:");
    expect(text).not.toContain("TCL number");
    expect(text).toContain("Within NZTA work-time limits");
    expect(text).toContain("Continuous work limit exceeded");
    expect(text).not.toContain("…");
    expect(text).not.toContain("...");
    expect(text).toContain(formatHoursMinutes(PARTIAL_DRIVING_SECONDS));
    expect(text).toContain(formatHoursMinutes(PARTIAL_WORK_SECONDS));
    expect(text).not.toContain("4h 22m");
    expect(text).not.toContain("12h 38m");
    expect(text).toContain("Frankton, Queenstown");
    expect(text).toContain("150000 to 150150 km");
    expect(text).toContain("(47m)");
    expect(text).toContain(REPORT_FOOTER);

    const footerX = footerOriginX(stream);
    expect(footerX).not.toBeNull();
    expect(footerX!).toBeLessThan(80);
  });

  it("gives the reason column enough width for a full-width table", () => {
    const pageWidth = 841.89 - 56;
    const columns = layoutReportColumns(pageWidth);
    const sum = columns.reduce((total, column) => total + column.width, 0);
    const reason = columns.find((column) => column.label === "Reason");

    expect(sum).toBeCloseTo(pageWidth, 2);
    expect(reason?.width).toBeGreaterThanOrEqual(140);
    columns.forEach((column) => {
      expect(column.width).toBeGreaterThan(30);
    });
  });

  it("summarises breaks without dropping a recorded duration", () => {
    const normalized = normalizeReportLog(sampleLog());
    expect(buildShiftDetailLine(normalized)).toContain("GPS: Frankton, Queenstown to Cromwell");
    expect(
      formatBreakDetails(sampleLog().breaks, () => "6:00 pm")
    ).toContain("47m");
  });
});
