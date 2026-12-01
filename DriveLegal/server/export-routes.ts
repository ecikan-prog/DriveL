import type { Express, Request, Response } from "express";
import { storagePut } from "./storage";
import XlsxPopulate from "xlsx-populate";

import { formatHoursMinutes } from "../lib/duration-format";
import {
  buildLogbookCsv,
  buildLogbookPdf,
} from "./logbook-report";

/**
 * DRIVE LEGAL EXPORT ROUTES
 *
 * Supports:
 * - CSV export
 * - PDF export
 * - Password-protected Excel export
 *
 * The mobile app must send the selected log records in req.body.logs.
 */

type ExportLog = {
  date?: string;
  driverType?: string;
    vehicleType?: string;
  vehicleRegistration?: string;
  complianceStatus?: "compliant" | "breach";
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

  breaks?: Array<{
    durationSeconds?: number;
    duration_seconds?: number;
  }>;
};

type NormalizedLog = {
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
};

function parseNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== "string" || value.trim() === "") {
    return false;
  }

  return !Number.isNaN(new Date(value).getTime());
}

function formatDate(value: unknown): string {
  if (!isValidDate(value)) {
    return typeof value === "string" ? value : "";
  }

  return new Date(value).toLocaleDateString("en-NZ", {
    timeZone: "Pacific/Auckland",
  });
}

function formatTime(value: unknown): string {
  if (!isValidDate(value)) {
    return typeof value === "string" ? value : "";
  }

  return new Date(value).toLocaleTimeString("en-NZ", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Pacific/Auckland",
  });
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

/** Date range label derived from the normalized log records. */
function getReportingPeriod(logs: NormalizedLog[]): string {
  const dates = logs.map((l) => l.date).filter(Boolean).sort();
  if (dates.length === 0) return "—";
  const first = dates[0];
  const last = dates[dates.length - 1];
  return first === last ? first : `${first} – ${last}`;
}

function normalizeLog(log: ExportLog): NormalizedLog {
  const startRaw = log.startTime ?? log.start_time ?? "";
  const endRaw = log.endTime ?? log.end_time ?? "";

  const breakSeconds = Array.isArray(log.breaks)
    ? log.breaks.reduce((total, breakEntry) => {
        return (
          total +
          parseNumber(
            breakEntry?.durationSeconds ??
              breakEntry?.duration_seconds ??
              0
          )
        );
      }, 0)
    : 0;

  const explicitDate =
    typeof log.date === "string" && log.date.trim() !== ""
      ? log.date
      : "";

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
  typeof log.complianceReason === "string" &&
  log.complianceReason.trim()
    ? log.complianceReason.trim()
    : "—",
    start: formatTime(startRaw),
    end: formatTime(endRaw),
    drivingSeconds: parseNumber(
      log.totalDrivingSeconds ??
        log.total_driving_seconds ??
        0
    ),
    workSeconds: parseNumber(
      log.totalWorkSeconds ??
        log.total_work_seconds ??
        0
    ),
    breakSeconds,
    distanceKm: parseNumber(
      log.distanceKm ??
        log.distance_km ??
        0
    ),
  };
}

function getLogsFromRequest(req: Request): NormalizedLog[] {
  const requestLogs = req.body?.logs;

  if (!Array.isArray(requestLogs)) {
    return [];
  }

  return requestLogs.map((log: ExportLog) => normalizeLog(log));
}

function escapeCsv(value: unknown): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function safeText(value: unknown): string {
  if (
    value === undefined ||
    value === null ||
    String(value).trim() === ""
  ) {
    return "—";
  }

  return String(value);
}

function validateExportRequest(
  req: Request,
  res: Response
): NormalizedLog[] | null {
  
 const logs = getLogsFromRequest(req);

  if (logs.length === 0) {
    res.status(400).json({
      error: "No log records were supplied for export.",
    });

    return null;
  }

  return logs;
}

export function exportRouter(app: Express): void {
  /**
   * CSV EXPORT
   */
  app.post(
    "/api/export/csv",
    async (req: Request, res: Response) => {
      try {
        const logs = validateExportRequest(req, res);

        if (!logs) {
          return;
        }

        const csv = buildLogbookCsv({
          logs: req.body?.logs,
          driverName: req.body?.driverName,
          licenceNumber: req.body?.licenceNumber,
          tclNumber: req.body?.tclNumber,
          tslNumber: req.body?.tslNumber,
        });

        const fileName = `exports/drive-legal-logbook-${Date.now()}.csv`;

        const { url } = await storagePut(
          fileName,
          Buffer.from(csv, "utf-8"),
          "text/csv; charset=utf-8"
        );

        return res.json({
          success: true,
          fileName,
          url,
          downloadUrl: url,
        });
      } catch (error: unknown) {
        console.error("[CSV EXPORT ERROR]", error);

        const message =
          error instanceof Error
            ? error.message
            : "CSV export failed.";

        return res.status(500).json({
          error: message,
        });
      }
    }
  );

  /**
   * PDF EXPORT
   */
  app.post(
    "/api/export/pdf",
    async (req: Request, res: Response) => {
      try {
        const logs = validateExportRequest(req, res);

        if (!logs) {
          return;
        }

        const pdfBuffer = await buildLogbookPdf({
          logs: req.body?.logs,
          driverName: req.body?.driverName,
          licenceNumber: req.body?.licenceNumber,
          tclNumber: req.body?.tclNumber,
          tslNumber: req.body?.tslNumber,
        });

        const fileName = `exports/drive-legal-report-${Date.now()}.pdf`;

        const { url } = await storagePut(
          fileName,
          pdfBuffer,
          "application/pdf"
        );

        return res.json({
          success: true,
          fileName,
          url,
          downloadUrl: url,
        });
      } catch (error: unknown) {
        console.error("[PDF EXPORT ERROR]", error);

        const message =
          error instanceof Error
            ? error.message
            : "PDF export failed.";

        return res.status(500).json({
          error: message,
        });
      }
    }
  );

  /**
   * EXCEL EXPORT
   */
  app.post(
    "/api/export/excel",
    async (req: Request, res: Response) => {
      try {
        const logs = validateExportRequest(req, res);

        if (!logs) {
          return;
        }

        const {
          driverName,
          licenceNumber,
          tclNumber,
          vehicleRegistration,
          vehicleRego,
          vehicleType,
          driverType,
          password,
        } = req.body ?? {};

        const workbook =
          await XlsxPopulate.fromBlankAsync();

        const sheet = workbook
          .sheet(0)
          .name("Logbook");

        // Title row — 12 columns
        sheet
          .range("A1:L1")
          .merged(true);

        sheet
          .cell("A1")
          .value("DRIVE LEGAL LOGBOOK REPORT")
          .style({
            bold: true,
            fill: "003366",
            fontColor: "FFFFFF",
            fontSize: 16,
            horizontalAlignment: "center",
            verticalAlignment: "center",
          });

        sheet.row(1).height(28);

        // Row 2: Driver | Licence
        sheet.cell("A2").value("Driver");
        sheet
          .range("B2:C2")
          .merged(true)
          .value(driverName || "");

        sheet.cell("D2").value("Licence");
        sheet
          .range("E2:H2")
          .merged(true)
          .value(licenceNumber || "");

        // Row 3: TSL number | Reporting period
        sheet.cell("A3").value("TSL number");
        sheet
          .range("B3:C3")
          .merged(true)
          .value(tclNumber || "—");

        sheet.cell("D3").value("Reporting period");
        sheet
          .range("E3:H3")
          .merged(true)
          .value(getReportingPeriod(logs));

        // Row 4: Generated
        sheet.cell("A4").value("Generated");
        sheet
          .range("B4:F4")
          .merged(true)
          .value(
            new Date().toLocaleString("en-NZ", {
              timeZone: "Pacific/Auckland",
            })
          );

        sheet
          .range("A2:H4")
          .style({
            border: true,
            verticalAlignment: "center",
          });

        sheet
          .range("A2:A4")
          .style({
            bold: true,
            fill: "EAF0F8",
          });

        sheet
          .range("D2:D3")
          .style({
            bold: true,
            fill: "EAF0F8",
          });

        // Table headers — 12 columns
        const headers = [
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
        ];

        headers.forEach((header, index) => {
          sheet
            .cell(6, index + 1)
            .value(header)
            .style({
              bold: true,
              fill: "003366",
              fontColor: "FFFFFF",
              horizontalAlignment: "center",
              verticalAlignment: "center",
              border: true,
            });
        });

        logs.forEach((log, index) => {
          const row = index + 7;

          sheet.cell(row, 1).value(log.date);
          sheet.cell(row, 2).value(log.driverType);
          sheet.cell(row, 3).value(log.vehicleType);
          sheet.cell(row, 4).value(log.vehicleRegistration);
          sheet.cell(row, 5).value(log.complianceStatus);
          sheet.cell(row, 6).value(log.complianceReason);
          sheet.cell(row, 7).value(log.start);
          sheet.cell(row, 8).value(log.end);

          sheet
            .cell(row, 9)
            .value(formatHoursMinutes(log.drivingSeconds));

          sheet
            .cell(row, 10)
            .value(formatHoursMinutes(log.workSeconds));

          sheet
            .cell(row, 11)
            .value(formatHoursMinutes(log.breakSeconds));

          sheet
            .cell(row, 12)
            .value(log.distanceKm);

          sheet
            .range(row, 1, row, 12)
            .style({
              border: true,
              verticalAlignment: "center",
            });

          if (index % 2 === 1) {
            sheet
              .range(row, 1, row, 12)
              .style({
                fill: "F3F6FA",
              });
          }
        });

        sheet.column("A").width(14); // Date
        sheet.column("B").width(16); // Driver Type
        sheet.column("C").width(16); // Vehicle
        sheet.column("D").width(20); // Vehicle Registration
        sheet.column("E").width(14); // Compliance
        sheet.column("F").width(36); // Compliance Reason
        sheet.column("G").width(12); // Start
        sheet.column("H").width(12); // End
        sheet.column("I").width(14); // Driving
        sheet.column("J").width(14); // Work
        sheet.column("K").width(14); // Breaks
        sheet.column("L").width(15); // Distance

        sheet.freezePanes(6, 0);

        const cleanPassword =
          typeof password === "string"
            ? password.trim()
            : "";

        const buffer =
          await workbook.outputAsync(
            cleanPassword
              ? {
                  password: cleanPassword,
                }
              : undefined
          );

        const fileName = `exports/drive-legal-logbook-${Date.now()}.xlsx`;

        const { url } = await storagePut(
          fileName,
          Buffer.from(buffer),
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        );

        return res.json({
          success: true,
          fileName,
          protected: Boolean(cleanPassword),
          url,
          downloadUrl: url,
        });
      } catch (error: unknown) {
        console.error(
          "[EXCEL EXPORT ERROR]",
          error
        );

        const message =
          error instanceof Error
            ? error.message
            : "Failed to generate Excel export.";

        return res.status(500).json({
          error: message,
        });
      }
    }
  );
}
