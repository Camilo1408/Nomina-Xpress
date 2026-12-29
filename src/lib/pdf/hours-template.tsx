import React from "react";
import { Document, Page, Text, View, StyleSheet, Image } from "@react-pdf/renderer";
import { formatDate, formatHours } from "@/lib/utils";
import { formatShift, type HoursEmployee, type HoursReport } from "@/lib/hours-report";
import type { PdfLogo } from "@/lib/pdf/payroll-template";

// Bordes siempre en su forma larga: @react-pdf no dibuja `border: 1`.
const line = (color: string) => ({ borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: color }) as const;

const styles = StyleSheet.create({
  page: { padding: 32, paddingBottom: 56, fontSize: 9, fontFamily: "Helvetica", color: "#2C1F15" },
  headerRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 },
  headerLeft: { flex: 1, paddingRight: 12 },
  title: { fontSize: 18, fontFamily: "Helvetica-Bold", marginBottom: 4 },
  subtitle: { fontSize: 11, color: "#7A6358" },
  logoBox: { width: 60, height: 60, alignItems: "center", justifyContent: "center" },
  logo: { maxWidth: 60, maxHeight: 60, objectFit: "contain" },
  employeeName: { fontSize: 14, fontFamily: "Helvetica-Bold", marginBottom: 8 },
  cards: { flexDirection: "row", gap: 8, marginBottom: 12 },
  card: { flex: 1, borderWidth: 1, borderStyle: "solid", borderColor: "#E0D5CA", borderRadius: 4, padding: 8 },
  cardLabel: { fontSize: 8, color: "#7A6358", marginBottom: 3 },
  cardValue: { fontSize: 12, fontFamily: "Helvetica-Bold" },
  warning: { fontSize: 9, color: "#8A5A00", backgroundColor: "#FBF3DF", borderRadius: 4, padding: "5 8", marginBottom: 10 },
  table: { borderWidth: 1, borderStyle: "solid", borderColor: "#E0D5CA" },
  tableHeader: { flexDirection: "row", backgroundColor: "#F2EDE6", padding: "6 8" },
  headerText: { fontSize: 9, fontFamily: "Helvetica-Bold", color: "#7A6358" },
  row: { flexDirection: "row", padding: "4.5 8", ...line("#E0D5CA") },
  // Domingo o festivo: fondo propio y texto en negrita, para que se note también en blanco y negro.
  specialRow: { backgroundColor: "#FBEDE5" },
  specialText: { fontFamily: "Helvetica-Bold", color: "#9A4522" },
  totalRow: { flexDirection: "row", padding: "6 8", borderTopWidth: 2, borderTopStyle: "solid", borderTopColor: "#2C1F15", backgroundColor: "#F2EDE6" },
  bold: { fontFamily: "Helvetica-Bold" },
  muted: { color: "#7A6358" },
  right: { textAlign: "right" },
  signature: { marginTop: 44, width: "50%" },
  signatureLine: { ...line("#7A6358"), marginBottom: 4 },
  footer: { position: "absolute", bottom: 24, left: 32, right: 32, ...line("#E0D5CA"), paddingTop: 6 },
  footerText: { fontSize: 8, color: "#A08878", textAlign: "center" },
});

const COL = { date: 2.1, first: 3, second: 3, hours: 1.2, type: 2.7 };

interface HoursPDFProps {
  tenantName: string;
  period: { from: string; to: string };
  report: HoursReport;
  primaryColor: string;
  logo?: PdfLogo;
}

function Header({ tenantName, period, primaryColor, logo }: Omit<HoursPDFProps, "report">) {
  return (
    <View style={styles.headerRow}>
      <View style={styles.headerLeft}>
        <Text style={[styles.title, { color: primaryColor }]}>{tenantName}</Text>
        <Text style={styles.subtitle}>
          Reporte de Horas — {formatDate(period.from)} al {formatDate(period.to)}
        </Text>
      </View>
      {logo && (
        <View style={styles.logoBox}>
          {/* eslint-disable-next-line jsx-a11y/alt-text */}
          <Image src={logo} style={styles.logo} />
        </View>
      )}
    </View>
  );
}

function Footer({ label }: { label: string }) {
  return (
    <View style={styles.footer} fixed>
      <Text
        style={styles.footerText}
        render={({ pageNumber, totalPages }) =>
          `${label}Generado el ${formatDate(new Date())} — Nómina Xpress — Página ${pageNumber} de ${totalPages}`
        }
      />
    </View>
  );
}

function EmployeeDays({ emp }: { emp: HoursEmployee }) {
  return (
    <View style={styles.table}>
      <View style={styles.tableHeader} fixed>
        <Text style={[{ flex: COL.date }, styles.headerText]}>Fecha</Text>
        <Text style={[{ flex: COL.first }, styles.headerText]}>Turno 1</Text>
        <Text style={[{ flex: COL.second }, styles.headerText]}>Turno 2</Text>
        <Text style={[{ flex: COL.hours }, styles.headerText, styles.right]}>Total</Text>
        <Text style={[{ flex: COL.type, paddingLeft: 12 }, styles.headerText]}>Tipo de día</Text>
      </View>
      {emp.days.map((d) => {
        const [first, ...rest] = d.shifts;
        const special = d.isSpecial ? styles.specialText : {};
        return (
          <View key={d.date} style={[styles.row, d.isSpecial ? styles.specialRow : {}]} wrap={false}>
            <Text style={[{ flex: COL.date }, special]}>{`${d.weekday.slice(0, 3)} ${formatDate(d.date)}`}</Text>
            <Text style={{ flex: COL.first }}>{formatShift(first)}</Text>
            <Text style={{ flex: COL.second }}>{rest.length > 0 ? rest.map(formatShift).join("\n") : "—"}</Text>
            <Text style={[{ flex: COL.hours }, styles.right, styles.bold]}>{formatHours(d.hours)}</Text>
            <Text style={[{ flex: COL.type, paddingLeft: 12 }, d.isSpecial ? special : styles.muted]}>{d.dayLabel}</Text>
          </View>
        );
      })}
      <View style={styles.totalRow} wrap={false}>
        <Text style={[{ flex: COL.date + COL.first + COL.second }, styles.bold]}>TOTAL DE HORAS TRABAJADAS</Text>
        <Text style={[{ flex: COL.hours }, styles.right, styles.bold]}>{formatHours(emp.totalHours)}</Text>
        <Text style={{ flex: COL.type, paddingLeft: 12 }} />
      </View>
    </View>
  );
}

export function HoursPDF({ report, ...header }: HoursPDFProps) {
  if (report.employees.length === 0) {
    return (
      <Document>
        <Page size="A4" style={styles.page}>
          <Header {...header} />
          <Text style={styles.muted}>No hay horas registradas en este período.</Text>
          <Footer label="" />
        </Page>
      </Document>
    );
  }

  return (
    <Document>
      {report.employees.map((emp) => (
        // Una hoja por persona: se puede imprimir y entregar por separado.
        <Page key={emp.employeeId} size="A4" style={styles.page}>
          <Header {...header} />
          <Text style={styles.employeeName}>{emp.name}</Text>
          <View style={styles.cards}>
            {[
              ["Días trabajados", String(emp.daysWorked)],
              ["Horas normales", formatHours(emp.normalHours)],
              ["Horas domingo / festivo", formatHours(emp.specialHours)],
              ["Total de horas", formatHours(emp.totalHours)],
            ].map(([label, value]) => (
              <View key={label} style={styles.card}>
                <Text style={styles.cardLabel}>{label}</Text>
                <Text style={styles.cardValue}>{value}</Text>
              </View>
            ))}
          </View>
          {emp.openShifts > 0 && (
            <Text style={styles.warning}>
              {emp.openShifts === 1
                ? "Hay 1 turno sin salida registrada: no suma horas en este reporte."
                : `Hay ${emp.openShifts} turnos sin salida registrada: no suman horas en este reporte.`}
            </Text>
          )}
          <EmployeeDays emp={emp} />
          <View style={styles.signature} wrap={false}>
            <View style={styles.signatureLine} />
            <Text style={styles.muted}>Firma del personal: {emp.name}</Text>
          </View>
          <Footer label={`${emp.name} — `} />
        </Page>
      ))}
    </Document>
  );
}
