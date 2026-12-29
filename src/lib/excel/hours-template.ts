import ExcelJS from "exceljs";
import { formatDate } from "@/lib/utils";
import type { LoadedLogo } from "@/lib/logo-loader";
import type { HoursReport, HoursShift } from "@/lib/hours-report";

// Horas, fechas y duraciones van como valores de Excel, no como texto: se pueden sumar y filtrar.
const DURATION = '[h]"h "mm"m"';
const TIME = "h:mm AM/PM";
const TIME_NEXT_DAY = 'h:mm AM/PM" (+1 día)"';
const DATE = "dd/mm/yyyy";

const solid = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
const HEADER_FILL = solid("FFF2EDE6");
const SPECIAL_FILL = solid("FFFBEDE5");
const SPECIAL_COLOR = "FF9A4522";

/** "HH:mm" como fracción del día, que es como Excel guarda una hora. */
const timeValue = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h * 60 + m) / 1440;
};
/** Horas como fracción del día, al minuto. */
const durationValue = (hours: number) => Math.round(hours * 60) / 1440;

function styleHeader(row: ExcelJS.Row) {
  row.eachCell((cell) => {
    cell.fill = HEADER_FILL;
    cell.font = { bold: true, color: { argb: "FF2C1F15" } };
    cell.border = { bottom: { style: "thin", color: { argb: "FFE0D5CA" } } };
    cell.alignment = { horizontal: "center", vertical: "middle", wrapText: true };
  });
}

function addTitle(ws: ExcelJS.Worksheet, lastCol: string, text: string, hex: string) {
  ws.mergeCells(`A1:${lastCol}1`);
  const cell = ws.getCell("A1");
  cell.value = text;
  cell.fill = solid("FF" + hex);
  cell.font = { bold: true, size: 14, color: { argb: "FFFAF7F2" } };
  cell.alignment = { horizontal: "center", vertical: "middle" };
}

function addEmptyNote(ws: ExcelJS.Worksheet, lastCol: string) {
  const row = ws.addRow(["No hay horas registradas en este período."]);
  ws.mergeCells(`A${row.number}:${lastCol}${row.number}`);
  row.getCell(1).font = { italic: true, color: { argb: "FF7A6358" } };
}

export async function generateHoursExcel(
  report: HoursReport,
  period: { from: string; to: string },
  tenantName: string,
  primaryColor: string,
  logo?: LoadedLogo | null
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const hex = primaryColor.replace("#", "");
  const title = `${tenantName} — Reporte de Horas ${formatDate(period.from)} al ${formatDate(period.to)}`;

  // ── Hoja 1: Resumen ───────────────────────────────────────────────────────
  const summary = workbook.addWorksheet("Resumen", { views: [{ state: "frozen", ySplit: 2 }] });
  summary.columns = [30, 13, 16, 20, 16, 16].map((width) => ({ width }));
  summary.getRow(1).height = 56;
  addTitle(summary, "E", title, hex);
  if (logo) {
    const imageId = workbook.addImage({
      buffer: logo.data as unknown as ExcelJS.Buffer,
      extension: logo.format === "jpg" ? "jpeg" : "png",
    });
    summary.addImage(imageId, { tl: { col: 5.05, row: 0.05 }, ext: { width: 64, height: 64 }, editAs: "oneCell" });
  }
  styleHeader(summary.addRow(["Personal", "Días trabajados", "Horas normales", "Horas domingo / festivo", "Total de horas", "Turnos sin salida"]));
  for (const e of report.employees) {
    const row = summary.addRow([
      e.name, e.daysWorked, durationValue(e.normalHours), durationValue(e.specialHours), durationValue(e.totalHours), e.openShifts,
    ]);
    for (const col of [3, 4, 5]) row.getCell(col).numFmt = DURATION;
    row.getCell(5).font = { bold: true };
    if (e.openShifts > 0) row.getCell(6).font = { bold: true, color: { argb: "FFB94040" } };
  }
  if (report.employees.length === 0) addEmptyNote(summary, "F");

  // ── Hoja 2: Detalle por día ───────────────────────────────────────────────
  // Una fila por empleado y día, sin subtotales en medio, para que los filtros funcionen.
  const detail = workbook.addWorksheet("Detalle por día", { views: [{ state: "frozen", ySplit: 2 }] });
  detail.columns = [30, 13, 13, 14, 20, 14, 20, 13, 34].map((width) => ({ width }));
  detail.getRow(1).height = 32;
  addTitle(detail, "I", title, hex);
  styleHeader(detail.addRow([
    "Personal", "Fecha", "Día", "Turno 1 entrada", "Turno 1 salida", "Turno 2 entrada", "Turno 2 salida", "Total del día", "Tipo de día",
  ]));

  const setShift = (row: ExcelJS.Row, col: number, shift: HoursShift | undefined) => {
    if (!shift) return;
    row.getCell(col).value = timeValue(shift.start);
    row.getCell(col).numFmt = TIME;
    row.getCell(col + 1).value = shift.end ? timeValue(shift.end) : "Sin salida";
    row.getCell(col + 1).numFmt = shift.nextDay ? TIME_NEXT_DAY : TIME;
    if (!shift.end) row.getCell(col + 1).font = { bold: true, color: { argb: "FFB94040" } };
  };

  for (const e of report.employees) {
    e.days.forEach((d, i) => {
      // Un día de más de dos turnos (registros antiguos) sigue en otra fila, sin repetir el total.
      for (let s = 0; s < d.shifts.length; s += 2) {
        const row = detail.addRow([e.name, new Date(`${d.date}T00:00:00Z`), d.weekday]);
        row.getCell(2).numFmt = DATE;
        setShift(row, 4, d.shifts[s]);
        setShift(row, 6, d.shifts[s + 1]);
        if (s === 0) {
          row.getCell(8).value = durationValue(d.hours);
          row.getCell(8).numFmt = DURATION;
          row.getCell(8).font = { bold: true };
        }
        row.getCell(9).value = d.dayLabel;
        for (let col = 1; col <= 9; col++) {
          const cell = row.getCell(col);
          if (col >= 2 && col <= 8) cell.alignment = { horizontal: "center" };
          if (d.isSpecial) cell.fill = SPECIAL_FILL;
          // Una línea marca dónde empieza cada persona.
          if (i === 0 && s === 0) cell.border = { top: { style: "medium", color: { argb: "FF8B6355" } } };
        }
        if (d.isSpecial) row.getCell(9).font = { bold: true, color: { argb: SPECIAL_COLOR } };
      }
    });
  }
  if (report.employees.length === 0) addEmptyNote(detail, "I");
  else detail.autoFilter = { from: { row: 2, column: 1 }, to: { row: detail.rowCount, column: 9 } };

  for (const ws of [summary, detail]) {
    ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "1:2" };
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
