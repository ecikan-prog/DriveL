import PDFDocument from "pdfkit";
import fs from "node:fs";
import path from "node:path";

import { formatHoursMinutes } from "../lib/duration-format";
import {
  formatBreakDetails,
  formatExportLocation,
  formatExportLocationPair,
  formatOdometerPair,
  toAsciiSpaces,
  type ExportBreak,
  type ExportLocation,
} from "../lib/export-text";

export const REPORT_SLOGAN = "Stay compliant. Drive with confidence.";

export const REPORT_FOOTER =
  "This report was generated from Drive Legal electronic logbook records.";

/** NZTA Transport Service Licence. "TCL number" was a label typo. */
export const TSL_NUMBER_LABEL = "TSL number";

const LOGO_PATH = path.resolve(process.cwd(), "assets/images/icon.png");

export const REPORT_COLUMN_WEIGHTS = [
  { label: "Date", weight: 70 },
  { label: "Driver Type", weight: 74 },
  { label: "Vehicle", weight: 54 },
  { label: "Rego", weight: 52 },
  { label: "Status", weight: 56 },
  { label: "Reason", weight: 168 },
  { label: "Start", weight: 50 },
  { label: "End", weight: 50 },
  { label: "Driving", weight: 50 },
  { label: "Work", weight: 46 },
  { label: "Breaks", weight: 46 },
  { label: "Distance", weight: 54 },
] as const;

export type ReportColumn = {
  label: string;
  width: number;
};

export function layoutReportColumns(pageWidth: number): ReportColumn[] {
  const total = REPORT_COLUMN_WEIGHTS.reduce(
    (sum, column) => sum + column.weight,
    0
  );
  let used = 0;

  return REPORT_COLUMN_WEIGHTS.map((column, index) => {
    const width =
      index === REPORT_COLUMN_WEIGHTS.length - 1
        ? round2(pageWidth - used)
        : round2((pageWidth * column.weight) / total);
    used = round2(used + width);
    return { label: column.label, width };
  });
}

export type ReportRequestLog = {
  date?: string;
  driverType?: string;
  vehicleType?: string;
  vehicleRegistration?: string;
  complianceStatus?: string;
  complianceReason?: string;
  startTime?: string;
  start_time?: string;
  endTime?: string;
  end_time?: string;
  totalDrivingSeconds?: number;
  total_driving_seconds?: number;
  totalWorkSeconds?: number;
  total_work_seconds?: number;
  distanceKm?: number;
  distance_km?: number;
  startOdometer?: number;
  endOdometer?: number;
  start_odometer?: number;
  end_odometer?: number;
  startLocation?: ExportLocation | null;
  endLocation?: ExportLocation | null;
  start_location?: ExportLocation | null;
  end_location?: ExportLocation | null;
  breaks?: Array<{
    durationSeconds?: number;
    duration_seconds?: number;
    startTime?: string;
    endTime?: string;
    start_time?: string;
    end_time?: string;
  }>;
};

export type NormalizedReportLog = {
  date: string;
  driverType: string;
  vehicleType: string;
  vehicleRegistration: string;
  complianceStatus: string;
  complianceReason: string;
  start: string;
  end: string;
  drivingSeconds: number;
  workSeconds: number;
  breakSeconds: number;
  distanceKm: number;
  startOdometer: number | null;
  endOdometer: number | null;
  startLocation: string;
  endLocation: string;
  locationSummary: string;
  breakDetails: string;
};

export type LogbookReportInput = {
  logs?: ReportRequestLog[] | null;
  driverName?: unknown;
  licenceNumber?: unknown;
  tclNumber?: unknown;
  tslNumber?: unknown;
  generatedAt?: Date;
};

export function resolveTslNumber(input: {
  tclNumber?: unknown;
  tslNumber?: unknown;
}): string {
  const value = input.tslNumber ?? input.tclNumber;
  return safeText(value);
}

export function normalizeReportLog(log: ReportRequestLog): NormalizedReportLog {
  const startRaw = log.startTime ?? log.start_time ?? "";
  const endRaw = log.endTime ?? log.end_time ?? "";
  const breaks = readBreaks(log);

  const breakSeconds = breaks.reduce(
    (total, entry) => total + (entry.durationSeconds ?? 0),
    0
  );

  const explicitDate =
    typeof log.date === "string" && log.date.trim() !== "" ? log.date.trim() : "";

  const startLocation = log.startLocation ?? log.start_location;
  const endLocation = log.endLocation ?? log.end_location;

  return {
    date: explicitDate || formatDate(startRaw),
    driverType: formatDriverType(log.driverType),
    vehicleType:
      typeof log.vehicleType === "string" && log.vehicleType.trim()
        ? log.vehicleType.trim()
        : "—",
    vehicleRegistration:
      typeof log.vehicleRegistration === "string" &&
      log.vehicleRegistration.trim()
        ? log.vehicleRegistration.trim().toUpperCase()
        : "—",
    complianceStatus:
      log.complianceStatus === "compliant"
        ? "Compliant"
        : log.complianceStatus === "breach"
          ? "Breach"
          : "—",
    complianceReason:
      typeof log.complianceReason === "string" && log.complianceReason.trim()
        ? log.complianceReason.trim()
        : "—",
    start: formatTime(startRaw),
    end: formatTime(endRaw),
    drivingSeconds: parseNumber(
      log.totalDrivingSeconds ?? log.total_driving_seconds ?? 0
    ),
    workSeconds: parseNumber(log.totalWorkSeconds ?? log.total_work_seconds ?? 0),
    breakSeconds,
    distanceKm: parseNumber(log.distanceKm ?? log.distance_km ?? 0),
    startOdometer: parseOptionalNumber(
      log.startOdometer ?? log.start_odometer
    ),
    endOdometer: parseOptionalNumber(log.endOdometer ?? log.end_odometer),
    startLocation: formatExportLocation(startLocation),
    endLocation: formatExportLocation(endLocation),
    locationSummary: formatExportLocationPair(startLocation, endLocation),
    breakDetails: formatBreakDetails(breaks, formatTime),
  };
}

export function buildShiftDetailLine(log: NormalizedReportLog): string {
  const odometer = formatOdometerPair(log.startOdometer, log.endOdometer);
  const odometerText =
    odometer === "—" ? "Odometer: —" : `Odometer: ${odometer} km`;

  return `${odometerText}    GPS: ${log.locationSummary}    Breaks: ${log.breakDetails}`;
}

export function buildLogbookCsv(input: LogbookReportInput): string {
  const logs = (input.logs ?? []).map((log) => normalizeReportLog(log));
  const generatedAt = formatGeneratedAt(input.generatedAt ?? new Date());

  const metadataRows = [
    ["Drive Legal Logbook Report"],
    [REPORT_SLOGAN],
    [],
    ["Driver", safeText(input.driverName)],
    ["Licence", safeText(input.licenceNumber)],
    [TSL_NUMBER_LABEL, resolveTslNumber(input)],
    ["Reporting period", getReportingPeriod(logs)],
    ["Generated", generatedAt],
    [],
  ];

  const header = [
    "Date",
    "Driver Type",
    "Vehicle",
    "Vehicle Registration",
    "Compliance",
    "Compliance Reason",
    "Start",
    "End",
    "Driving",
    "Work",
    "Breaks",
    "Distance (km)",
    "Start Odometer",
    "End Odometer",
    "Start Location",
    "End Location",
    "Break Details",
  ];

  const rows = logs.map((log) => [
    log.date,
    log.driverType,
    log.vehicleType,
    log.vehicleRegistration,
    log.complianceStatus,
    log.complianceReason,
    log.start,
    log.end,
    formatHoursMinutes(log.drivingSeconds),
    formatHoursMinutes(log.workSeconds),
    formatHoursMinutes(log.breakSeconds),
    log.distanceKm.toFixed(1),
    log.startOdometer ?? "",
    log.endOdometer ?? "",
    log.startLocation,
    log.endLocation,
    log.breakDetails,
  ]);

  const metadataCsv = metadataRows
    .map((row) => row.map(escapeCsv).join(","))
    .join("\r\n");

  return `\uFEFF${metadataCsv}\r\n${[header, ...rows]
    .map((row) => row.map(escapeCsv).join(","))
    .join("\r\n")}`;
}

export function buildLogbookPdf(input: LogbookReportInput): Promise<Buffer> {
  const logs = (input.logs ?? []).map((log) => normalizeReportLog(log));
  const generatedAt = input.generatedAt ?? new Date();
  const tslNumber = resolveTslNumber(input);

  const document = new PDFDocument({
    size: "A4",
    layout: "landscape",
    margins: {
      top: 36,
      bottom: 36,
      left: 28,
      right: 28,
    },
    info: {
      Title: "Drive Legal Logbook Report",
      Author: safeText(input.driverName),
      Subject: "Driver work-time and logbook report",
      Creator: "Drive Legal",
    },
  });

  const chunks: Buffer[] = [];
  document.on("data", (chunk: Buffer | Uint8Array) => {
    chunks.push(Buffer.from(chunk));
  });

  const pdfComplete = new Promise<Buffer>((resolve, reject) => {
    document.on("end", () => resolve(Buffer.concat(chunks)));
    document.on("error", reject);
  });

  const pageWidth =
    document.page.width - document.page.margins.left - document.page.margins.right;
  const columns = layoutReportColumns(pageWidth);
  const tableLeft = document.page.margins.left;

  const drawHeader = (): void => {
    const headerTop = document.y;
    const logoWidth = 72;
    const logoHeight = 42;

    document
      .fillColor("#003366")
      .font("Helvetica-Bold")
      .fontSize(20)
      .text("Drive Legal Logbook Report", tableLeft, headerTop, {
        width: pageWidth - logoWidth - 16,
        align: "left",
      });

    document
      .fillColor("#4A5568")
      .font("Helvetica-Oblique")
      .fontSize(10)
      .text(REPORT_SLOGAN, tableLeft, headerTop + 26, {
        width: pageWidth - logoWidth - 16,
      });

    if (fs.existsSync(LOGO_PATH)) {
      document.image(LOGO_PATH, tableLeft + pageWidth - logoWidth, headerTop, {
        fit: [logoWidth, logoHeight],
        align: "right",
      });
    }

    document.y = headerTop + 52;
    document.x = tableLeft;
    document.fillColor("#4A5568").font("Helvetica").fontSize(10);
    document.text(`Driver: ${safeText(input.driverName)}`, tableLeft, document.y, {
      width: pageWidth,
    });
    document.text(`Licence: ${safeText(input.licenceNumber)}`, {
      width: pageWidth,
    });
    document.text(`${TSL_NUMBER_LABEL}: ${tslNumber}`, { width: pageWidth });
    document.text(`Reporting period: ${getReportingPeriod(logs)}`, {
      width: pageWidth,
    });
    document.text(`Generated: ${formatGeneratedAt(generatedAt)}`, {
      width: pageWidth,
    });
    document.moveDown(0.6);
    document.x = tableLeft;
  };

  const drawTableHeader = (): void => {
    const y = document.y;
    const rowHeight = 22;

    document.rect(tableLeft, y, pageWidth, rowHeight).fill("#003366");

    let x = tableLeft;
    document.fillColor("#FFFFFF").font("Helvetica-Bold").fontSize(8);

    columns.forEach((column) => {
      document.text(column.label, x + 4, y + 6, {
        width: column.width - 8,
        align: "left",
        lineBreak: false,
      });
      x += column.width;
    });

    document.y = y + rowHeight;
    document.x = tableLeft;
  };

  const drawRecord = (log: NormalizedReportLog, rowIndex: number): void => {
    const values = [
      safeText(log.date),
      abbrevDriverType(log.driverType),
      safeText(log.vehicleType),
      safeText(log.vehicleRegistration),
      safeText(log.complianceStatus),
      safeText(log.complianceReason),
      safeText(log.start),
      safeText(log.end),
      formatHoursMinutes(log.drivingSeconds),
      formatHoursMinutes(log.workSeconds),
      formatHoursMinutes(log.breakSeconds),
      `${log.distanceKm.toFixed(1)} km`,
    ];
    const detail = buildShiftDetailLine(log);

    document.font("Helvetica").fontSize(8);
    let mainTextHeight = 10;
    values.forEach((value, index) => {
      const height = document.heightOfString(value, {
        width: Math.max(8, columns[index].width - 8),
      });
      mainTextHeight = Math.max(mainTextHeight, height);
    });
    const rowHeight = mainTextHeight + 10;

    document.font("Helvetica").fontSize(7.5);
    const detailTextHeight = document.heightOfString(detail, {
      width: pageWidth - 10,
    });
    const detailHeight = detailTextHeight + 8;
    const bottomLimit = document.page.height - document.page.margins.bottom;

    if (document.y + rowHeight + detailHeight > bottomLimit) {
      document.addPage();
      document.x = tableLeft;
      drawHeader();
      drawTableHeader();
    }

    const y = document.y;

    if (rowIndex % 2 === 1) {
      document.rect(tableLeft, y, pageWidth, rowHeight).fill("#F3F6FA");
    }

    document
      .rect(tableLeft, y, pageWidth, rowHeight)
      .lineWidth(0.5)
      .strokeColor("#CBD5E1")
      .stroke();

    let x = tableLeft;
    document.fillColor("#1F2937").font("Helvetica").fontSize(8);

    values.forEach((value, columnIndex) => {
      const width = columns[columnIndex]?.width ?? 40;
      document.text(value, x + 4, y + 5, {
        width: width - 8,
        align: "left",
      });

      if (columnIndex < values.length - 1) {
        document
          .moveTo(x + width, y)
          .lineTo(x + width, y + rowHeight)
          .strokeColor("#CBD5E1")
          .lineWidth(0.5)
          .stroke();
      }

      x += width;
    });

    const detailY = y + rowHeight;
    document.rect(tableLeft, detailY, pageWidth, detailHeight).fill("#EEF3FA");
    document
      .rect(tableLeft, detailY, pageWidth, detailHeight)
      .lineWidth(0.5)
      .strokeColor("#CBD5E1")
      .stroke();

    document.fillColor("#334155").font("Helvetica").fontSize(7.5).text(detail, tableLeft + 5, detailY + 4, {
      width: pageWidth - 10,
    });

    document.y = detailY + detailHeight;
    document.x = tableLeft;
  };

  drawHeader();
  drawTableHeader();
  logs.forEach((log, index) => drawRecord(log, index));

  const footerHeight = 14;
  let footerY = document.y + 12;
  const bottomLimit = document.page.height - document.page.margins.bottom;
  if (footerY + footerHeight > bottomLimit) {
    document.addPage();
    footerY = document.page.margins.top;
  }

  document.x = tableLeft;
  document
    .fillColor("#64748B")
    .font("Helvetica")
    .fontSize(8)
    .text(REPORT_FOOTER, tableLeft, footerY, {
      width: pageWidth,
      align: "left",
    });

  document.end();
  return pdfComplete;
}

function readBreaks(log: ReportRequestLog): ExportBreak[] {
  if (!Array.isArray(log.breaks)) return [];

  return log.breaks.map((entry) => ({
    startTime: entry?.startTime ?? entry?.start_time,
    endTime: entry?.endTime ?? entry?.end_time,
    durationSeconds: parseNumber(
      entry?.durationSeconds ?? entry?.duration_seconds ?? 0
    ),
  }));
}

function parseNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function parseOptionalNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() === "") return false;
  return !Number.isNaN(new Date(value).getTime());
}

function formatDate(value: unknown): string {
  if (!isValidDate(value)) return typeof value === "string" ? value : "";

  return toAsciiSpaces(
    new Date(value).toLocaleDateString("en-NZ", {
      timeZone: "Pacific/Auckland",
    })
  );
}

function formatTime(value: unknown): string {
  if (!isValidDate(value)) return typeof value === "string" ? toAsciiSpaces(value) : "";

  return toAsciiSpaces(
    new Date(value).toLocaleTimeString("en-NZ", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Pacific/Auckland",
    })
  );
}

function formatGeneratedAt(date: Date): string {
  return toAsciiSpaces(
    date.toLocaleString("en-NZ", {
      timeZone: "Pacific/Auckland",
    })
  );
}

function formatDriverType(value: unknown): string {
  switch (value) {
    case "small_passenger":
      return "Small Passenger";
    case "goods":
      return "Goods Vehicle";
    case "large_passenger":
      return "Large Passenger";
    case "vehicle_recovery":
      return "Vehicle Recovery";
    default:
      return "—";
  }
}

function abbrevDriverType(longForm: string): string {
  switch (longForm) {
    case "Small Passenger":
      return "SPS";
    case "Goods Vehicle":
      return "Goods";
    case "Large Passenger":
      return "Lge Pass";
    case "Vehicle Recovery":
      return "Recovery";
    default:
      return longForm || "—";
  }
}

function getReportingPeriod(logs: NormalizedReportLog[]): string {
  const dates = logs
    .map((log) => log.date)
    .filter(Boolean)
    .sort();
  if (dates.length === 0) return "—";
  const first = dates[0];
  const last = dates[dates.length - 1];
  return first === last ? first : `${first} – ${last}`;
}

function safeText(value: unknown): string {
  if (value === undefined || value === null || String(value).trim() === "") {
    return "—";
  }
  return toAsciiSpaces(String(value));
}

function escapeCsv(value: unknown): string {
  return `"${toAsciiSpaces(String(value ?? "")).replace(/"/g, '""')}"`;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
