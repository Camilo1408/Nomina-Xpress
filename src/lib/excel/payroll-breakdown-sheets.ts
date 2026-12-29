import type ExcelJS from "exceljs";
import { quincenaLabel, type BreakdownLine, type EmployeeBreakdown } from "@/lib/payroll-breakdown";

// Hojas de desglose del Excel de nómina y de turnos: una fila por dato, con su quincena, y un
// subtotal por empleado y quincena. Los valores son números y fechas de Excel, no texto.

const MONEY = '"$"#,##0';
const HOURS = '0.00"h"';
const DATE = "dd/mm/yyyy";
const solid = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } });
const HEADER_FILL = solid("FFF2EDE6");
const SUBTOTAL_FILL = solid("FFF9F5F0");
const RED = "FFB94040";
const GREEN = "FF6B8E6B";
const MUTED = "FF7A6358";

interface Column {
  header: string;
  width: number;
  format?: string;
}
type Value = string | number | Date | null;

const weekday = new Intl.DateTimeFormat("es-CO", { weekday: "long", timeZone: "UTC" });
const utcDate = (date: string) => new Date(`${date}T00:00:00Z`);

function addSheet(workbook: ExcelJS.Workbook, name: string, columns: Column[]) {
  const ws = workbook.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
  ws.columns = columns.map(({ width }) => ({ width }));
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: "1:1" };
  ws.addRow(columns.map((c) => c.header)).eachCell((cell) => {
    cell.fill = HEADER_FILL;
    cell.font = { bold: true, color: { argb: "FF2C1F15" } };
    cell.border = { bottom: { style: "thin", color: { argb: "FFE0D5CA" } } };
    cell.alignment = { horizontal: "center" };
  });

  const add = (values: Value[]) => {
    const row = ws.addRow(values);
    columns.forEach(({ format }, i) => { if (format) row.getCell(i + 1).numFmt = format; });
    return row;
  };
  const strong = (values: Value[], fill: ExcelJS.Fill) => {
    const row = add(values);
    for (let c = 1; c <= columns.length; c++) {
      row.getCell(c).font = { bold: true };
      row.getCell(c).fill = fill;
    }
    return row;
  };
  const note = (text: string) => {
    const row = ws.addRow([text]);
    ws.mergeCells(row.number, 1, row.number, columns.length);
    row.getCell(1).font = { italic: true, size: 9, color: { argb: MUTED } };
  };
  /** El filtro cubre los datos; el TOTAL y las notas van después. */
  const filterHere = () => {
    if (ws.rowCount > 1) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: ws.rowCount, column: columns.length } };
  };
  return { add, note, filterHere, subtotal: (v: Value[]) => strong(v, SUBTOTAL_FILL), total: (v: Value[]) => strong(v, HEADER_FILL) };
}

/** Filas consecutivas de la misma quincena (ya vienen ordenadas). */
function byQuincena<T extends { quincena: string }>(rows: T[]): [string, T[]][] {
  const groups = new Map<string, T[]>();
  for (const r of rows) groups.set(r.quincena, [...(groups.get(r.quincena) ?? []), r]);
  return [...groups];
}
const sum = (values: number[]) => values.reduce((s, v) => s + v, 0);
const paid = (rows: BreakdownLine[]) => sum(rows.filter((r) => r.origin !== "Concurso (informativo)").map((r) => r.amount));

function addQuincenasSheet(workbook: ExcelJS.Workbook, data: EmployeeBreakdown[]) {
  const money = (header: string, width = 16): Column => ({ header, width, format: MONEY });
  const ws = addSheet(workbook, "Por quincena", [
    { header: "Personal", width: 28 }, { header: "Quincena", width: 20 }, { header: "Horas", width: 12, format: HOURS },
    money("Bruto"), money("Ajustes"), money("Bonos"), money("Descuentos"), money("Total final"), money("Propinas *"), money("Bono Concurso *", 18),
  ]);
  const rows = data.flatMap((e) => e.quincenas.map((q) => ({ name: e.employeeName, ...q })));
  for (const q of rows) {
    const row = ws.add([
      q.name, quincenaLabel(q.quincena), q.hours, q.grossPay, q.adjustments, q.bonuses, q.discounts, q.finalPay, q.tips, q.contestBonus,
    ]);
    row.getCell(8).font = { bold: true };
  }
  if (rows.length === 0) return ws.note("No hay movimientos en este período.");
  ws.filterHere();
  ws.total(["TOTAL", "", ...(["hours", "grossPay", "adjustments", "bonuses", "discounts", "finalPay", "tips", "contestBonus"] as const)
    .map((k) => sum(rows.map((r) => r[k])))]);
  ws.note("* Informativo: las propinas y los bonos por concurso no se suman al Total final.");
  ws.note("Cada quincena se redondea por separado y nunca baja de $0, como se paga. Por eso la suma puede diferir del Resumen.");
}

function addLinesSheet(
  workbook: ExcelJS.Workbook, name: string, data: EmployeeBreakdown[], key: "discounts" | "bonuses", color: string, empty: string
) {
  const ws = addSheet(workbook, name, [
    { header: "Personal", width: 28 }, { header: "Quincena", width: 20 }, { header: "Concepto", width: 34 },
    { header: "Origen", width: 24 }, { header: "Detalle", width: 44 }, { header: "Valor", width: 16, format: MONEY },
  ]);
  const all = data.flatMap((e) => e[key]);
  if (all.length === 0) return ws.note(empty);
  for (const e of data) {
    for (const [quincena, lines] of byQuincena(e[key])) {
      for (const l of lines) {
        const row = ws.add([e.employeeName, quincenaLabel(quincena), l.concept, l.origin, l.detail, l.amount]);
        row.getCell(6).font = { color: { argb: l.origin === "Concurso (informativo)" ? MUTED : color } };
      }
      ws.subtotal([e.employeeName, quincenaLabel(quincena), "Subtotal quincena", "", "", paid(lines)]);
    }
  }
  ws.filterHere();
  ws.total(["TOTAL", "", "", "", "", paid(all)]);
  if (all.some((l) => l.origin === "Concurso (informativo)")) {
    ws.note("Los bonos por concurso se listan como información: no entran en los subtotales ni en el total.");
  }
}

function addTipsSheet(workbook: ExcelJS.Workbook, data: EmployeeBreakdown[]) {
  const ws = addSheet(workbook, "Propinas por día", [
    { header: "Personal", width: 28 }, { header: "Quincena", width: 20 }, { header: "Fecha", width: 18, format: DATE },
    { header: "Día", width: 13 }, { header: "Horas", width: 11, format: HOURS }, { header: "% Propina", width: 11, format: 'General"%"' },
    { header: "Horas efectivas", width: 16, format: HOURS }, { header: "Propina por hora", width: 17, format: MONEY },
    { header: "Propina", width: 16, format: MONEY },
  ]);
  const all = data.flatMap((e) => e.tips);
  if (all.length === 0) return ws.note("No hay propinas en este período.");
  for (const e of data) {
    for (const [quincena, tips] of byQuincena(e.tips)) {
      for (const t of tips) {
        const date = utcDate(t.date);
        const row = ws.add([
          e.employeeName, quincenaLabel(quincena), date, weekday.format(date), t.hoursWorked, t.tipPercent, t.effectiveHours,
          t.effectiveHours > 0 ? t.amount / t.effectiveHours : 0, t.amount,
        ]);
        row.getCell(9).font = { color: { argb: GREEN } };
      }
      ws.subtotal([
        e.employeeName, quincenaLabel(quincena), "Subtotal quincena", "", sum(tips.map((t) => t.hoursWorked)), null,
        sum(tips.map((t) => t.effectiveHours)), null, sum(tips.map((t) => t.amount)),
      ]);
    }
  }
  ws.filterHere();
  ws.total(["TOTAL", "", "", "", sum(all.map((t) => t.hoursWorked)), null, sum(all.map((t) => t.effectiveHours)), null, sum(all.map((t) => t.amount))]);
  ws.note("Las propinas son informativas: no se suman al Total Final del Resumen.");
}

export function addBreakdownSheets(workbook: ExcelJS.Workbook, data: EmployeeBreakdown[]) {
  addQuincenasSheet(workbook, data);
  addLinesSheet(workbook, "Descuentos", data, "discounts", RED, "No hay descuentos en este período.");
  addLinesSheet(workbook, "Bonos", data, "bonuses", GREEN, "No hay bonos en este período.");
  addTipsSheet(workbook, data);
}
