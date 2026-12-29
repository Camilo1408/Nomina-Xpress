import React from "react";
import { Document, Page, Text, View, StyleSheet, Image } from "@react-pdf/renderer";
import { formatCurrency, formatHours } from "@/lib/utils";
import type { PayrollWithExtras } from "@/lib/report-types";

type PayrollWithTips = PayrollWithExtras;

const styles = StyleSheet.create({
  page: { padding: 32, fontSize: 10, fontFamily: "Helvetica", color: "#2C1F15" },
  headerRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 20 },
  headerLeft: { flex: 1, paddingRight: 12 },
  title: { fontSize: 18, fontFamily: "Helvetica-Bold", marginBottom: 4 },
  subtitle: { fontSize: 11, color: "#7A6358" },
  // Caja de logo fija (cuadrada) para mantener simetría sin importar el aspect ratio del archivo.
  logoBox: { width: 70, height: 70, alignItems: "center", justifyContent: "center" },
  logo: { maxWidth: 70, maxHeight: 70, objectFit: "contain" },
  section: { marginBottom: 16 },
  employeeName: { fontSize: 12, fontFamily: "Helvetica-Bold", marginBottom: 6, color: "#C1643F" },
  table: { borderWidth: 1, borderStyle: "solid", borderColor: "#E0D5CA", borderRadius: 4 },
  tableHeader: { flexDirection: "row", backgroundColor: "#F2EDE6", padding: "6 8" },
  tableRow: { flexDirection: "row", padding: "5 8", borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: "#E0D5CA" },
  tableRowAlt: { flexDirection: "row", padding: "5 8", borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: "#E0D5CA", backgroundColor: "#FDFAF7" },
  col1: { flex: 3 },
  col2: { flex: 2, textAlign: "right" },
  col3: { flex: 2, textAlign: "right" },
  col4: { flex: 2, textAlign: "right" },
  headerText: { fontSize: 9, fontFamily: "Helvetica-Bold", color: "#7A6358" },
  totalRow: { flexDirection: "row", padding: "6 8", borderTopWidth: 2, borderTopStyle: "solid", borderTopColor: "#2C1F15", backgroundColor: "#F2EDE6" },
  totalLabel: { flex: 5, fontFamily: "Helvetica-Bold", fontSize: 11 },
  totalValue: { flex: 2, fontFamily: "Helvetica-Bold", fontSize: 11, textAlign: "right" },
  netPay: { color: "#6B8E6B" },
  footer: { position: "absolute", bottom: 24, left: 32, right: 32, borderTopWidth: 1, borderTopStyle: "solid", borderTopColor: "#E0D5CA", paddingTop: 6 },
  footerText: { fontSize: 8, color: "#A08878", textAlign: "center" },
  divider: { borderBottomWidth: 1, borderBottomStyle: "solid", borderBottomColor: "#E0D5CA", marginVertical: 12 },
  summaryLine: { flexDirection: "row", justifyContent: "space-between", marginBottom: 3 },
  signatureBlock: { marginTop: 10, paddingTop: 6 },
  signatureLine: { borderBottomWidth: 1, borderBottomStyle: "solid", borderBottomColor: "#7A6358", marginTop: 18, width: "70%" },
  signatureLabel: { fontSize: 9, color: "#7A6358", marginTop: 4 },
});

export type PdfReportType = "payroll" | "shifts";

// `@react-pdf/renderer` server-side acepta:
//   - una URL absoluta (https://…)
//   - un objeto { data: Buffer, format: "png" | "jpg" }
// Aquí aceptamos cualquiera de los dos para flexibilidad con Cloudinary o disco local.
export type PdfLogo = string | { data: Buffer; format: "png" | "jpg" } | null | undefined;

interface PayrollPDFProps {
  tenantName: string;
  period: { from: string; to: string };
  employees: PayrollWithTips[];
  primaryColor: string;
  reportType?: PdfReportType;
  logo?: PdfLogo;
}

/** Líneas de un empleado que caben con holgura en una hoja A4, junto a su firma. */
const MAX_LINES_TOGETHER = 20;
const lineCount = (e: PayrollWithTips) =>
  e.rateSegments.length * 2 + e.adjustments.length + e.bonuses.length + e.discounts.length + e.contestBonuses.length;

const REPORT_TITLES: Record<PdfReportType, string> = {
  payroll: "Reporte de Nómina",
  shifts: "Reporte de Turnos",
};

export function PayrollPDF({
  tenantName,
  period,
  employees,
  primaryColor,
  reportType = "payroll",
  logo,
}: PayrollPDFProps) {
  const totalGross = employees.reduce((s, e) => s + e.grossPay, 0);
  const totalTips = employees.reduce((s, e) => s + e.totalTips, 0);
  const totalContestBonus = employees.reduce((s, e) => s + e.totalContestBonus, 0);
  const totalBonuses = employees.reduce((s, e) => s + e.totalBonuses, 0);
  const totalDiscounts = employees.reduce((s, e) => s + e.totalDiscounts, 0);
  const totalNet = employees.reduce((s, e) => s + e.finalPay, 0);
  const reportTitle = REPORT_TITLES[reportType];

  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <View style={styles.headerRow}>
          <View style={styles.headerLeft}>
            <Text style={[styles.title, { color: primaryColor }]}>{tenantName}</Text>
            <Text style={styles.subtitle}>{reportTitle} — {period.from} al {period.to}</Text>
          </View>
          {logo && (
            <View style={styles.logoBox}>
              {/* eslint-disable-next-line jsx-a11y/alt-text */}
              <Image src={logo} style={styles.logo} />
            </View>
          )}
        </View>

        {employees.map((emp) => (
          // Un empleado se mantiene junto si cabe en una hoja; con más líneas se parte entre filas.
          <View key={emp.employeeId} style={styles.section} wrap={lineCount(emp) > MAX_LINES_TOGETHER}>
            <Text style={styles.employeeName}>{emp.employeeName}</Text>
            <View style={styles.table}>
              <View style={styles.tableHeader}>
                <Text style={[styles.col1, styles.headerText]}>Concepto</Text>
                <Text style={[styles.col2, styles.headerText]}>Horas</Text>
                <Text style={[styles.col3, styles.headerText]}>Tarifa/h</Text>
                <Text style={[styles.col4, styles.headerText]}>Subtotal</Text>
              </View>
              {/* RN-22: una fila por tarifa. Con una sola tarifa se ve igual que siempre. */}
              {emp.rateSegments.map((seg, si) => {
                const desde = emp.rateSegments.length > 1 && seg.effectiveFrom ? ` (desde ${seg.effectiveFrom})` : "";
                return (
                  <View key={seg.effectiveFrom ?? si}>
                    {(seg.normalHours > 0 || emp.rateSegments.length === 1) && (
                      <View style={styles.tableRow} wrap={false}>
                        <Text style={styles.col1}>{`Horas normales${desde}`}</Text>
                        <Text style={styles.col2}>{formatHours(seg.normalHours)}</Text>
                        <Text style={styles.col3}>{formatCurrency(seg.hourlyRateNormal)}</Text>
                        <Text style={styles.col4}>{formatCurrency(seg.normalPay)}</Text>
                      </View>
                    )}
                    {seg.specialHours > 0 && (
                      <View style={styles.tableRowAlt} wrap={false}>
                        <Text style={styles.col1}>{`Horas especiales (Dom/Fest)${desde}`}</Text>
                        <Text style={styles.col2}>{formatHours(seg.specialHours)}</Text>
                        <Text style={styles.col3}>{formatCurrency(seg.hourlyRateSpecial)}</Text>
                        <Text style={styles.col4}>{formatCurrency(seg.specialPay)}</Text>
                      </View>
                    )}
                  </View>
                );
              })}
              {emp.rateSegments.length === 0 && (
                <View style={styles.tableRow} wrap={false}>
                  <Text style={styles.col1}>Horas normales</Text>
                  <Text style={styles.col2}>{formatHours(0)}</Text>
                  <Text style={styles.col3}>{formatCurrency(emp.hourlyRateNormal)}</Text>
                  <Text style={styles.col4}>{formatCurrency(0)}</Text>
                </View>
              )}
              {emp.adjustments.map((adj, i) => (
                <View key={i} style={i % 2 === 0 ? styles.tableRow : styles.tableRowAlt} wrap={false}>
                  <Text style={styles.col1}>{adj.description}</Text>
                  <Text style={styles.col2}></Text>
                  <Text style={styles.col3}>{adj.type === "BONUS" ? "Bono" : "Descuento"}</Text>
                  <Text style={[styles.col4, { color: adj.type === "BONUS" ? "#6B8E6B" : "#B94040" }]}>
                    {adj.type === "BONUS" ? "+" : "-"}{formatCurrency(adj.amount)}
                  </Text>
                </View>
              ))}
              {emp.bonuses.map((b, i) => (
                <View key={`${b.bonusId}-${i}`} style={(emp.adjustments.length + i) % 2 === 0 ? styles.tableRow : styles.tableRowAlt} wrap={false}>
                  <Text style={styles.col1}>Bono: {b.name}</Text>
                  <Text style={styles.col2}></Text>
                  <Text style={styles.col3}>Bono</Text>
                  <Text style={[styles.col4, { color: "#6B8E6B" }]}>+{formatCurrency(b.appliedAmount)}</Text>
                </View>
              ))}
              {emp.totalBonuses > 0 && (
                <View style={styles.tableRow} wrap={false}>
                  <Text style={[styles.col1, { fontFamily: "Helvetica-Bold" }]}>Total bonos</Text>
                  <Text style={styles.col2}></Text>
                  <Text style={styles.col3}></Text>
                  <Text style={[styles.col4, { color: "#6B8E6B", fontFamily: "Helvetica-Bold" }]}>+{formatCurrency(emp.totalBonuses)}</Text>
                </View>
              )}
              {emp.discounts.map((d, i) => (
                <View key={`${d.discountId}-${i}`} style={i % 2 === 0 ? styles.tableRowAlt : styles.tableRow} wrap={false}>
                  <Text style={styles.col1}>Descuento: {d.name}</Text>
                  <Text style={styles.col2}></Text>
                  <Text style={styles.col3}>Descuento</Text>
                  <Text style={[styles.col4, { color: "#B94040" }]}>-{formatCurrency(d.appliedAmount)}</Text>
                </View>
              ))}
              {emp.totalDiscounts > 0 && (
                <View style={styles.tableRow} wrap={false}>
                  <Text style={[styles.col1, { fontFamily: "Helvetica-Bold" }]}>Total descuentos</Text>
                  <Text style={styles.col2}></Text>
                  <Text style={styles.col3}></Text>
                  <Text style={[styles.col4, { color: "#B94040", fontFamily: "Helvetica-Bold" }]}>-{formatCurrency(emp.totalDiscounts)}</Text>
                </View>
              )}
              <View style={styles.totalRow} wrap={false}>
                <Text style={styles.totalLabel}>TOTAL FINAL A PAGAR</Text>
                <Text style={[styles.totalValue, styles.netPay]}>{formatCurrency(emp.finalPay)}</Text>
              </View>
              {emp.totalTips > 0 && (
                <View style={[styles.tableRow, { backgroundColor: "#FFF8F4" }]} wrap={false}>
                  <Text style={[styles.col1, { color: "#7A6358", fontSize: 9 }]}>Propinas acumuladas del período (informativo)</Text>
                  <Text style={styles.col2}></Text>
                  <Text style={styles.col3}></Text>
                  <Text style={[styles.col4, { color: "#C1643F", fontSize: 9 }]}>{formatCurrency(emp.totalTips)}</Text>
                </View>
              )}
              {/* Bonos de concurso: mismo tratamiento informativo que las propinas.
                  Nunca entran en TOTAL FINAL A PAGAR. */}
              {emp.contestBonuses.map((cb) => (
                <View key={cb.paymentId} style={[styles.tableRow, { backgroundColor: "#FFF8F4" }]} wrap={false}>
                  <Text style={[styles.col1, { color: "#7A6358", fontSize: 9 }]}>
                    Bono concurso: {cb.contestName} · {cb.itemName}
                    {cb.totalInstallments > 1 ? ` (cuota ${cb.installment} de ${cb.totalInstallments})` : ""}
                    {cb.status === "PENDIENTE" ? " — pendiente de pago" : ""}
                  </Text>
                  <Text style={styles.col2}></Text>
                  <Text style={styles.col3}></Text>
                  <Text style={[styles.col4, { color: "#C1643F", fontSize: 9 }]}>{formatCurrency(cb.amount)}</Text>
                </View>
              ))}
              {(emp.totalTips > 0 || emp.totalContestBonus > 0) && (
                <View style={[styles.tableRow, { backgroundColor: "#FFF8F4" }]} wrap={false}>
                  <Text style={[styles.col1, { color: "#7A6358", fontSize: 9, fontFamily: "Helvetica-Bold" }]}>
                    Total informativo recibido
                  </Text>
                  <Text style={styles.col2}></Text>
                  <Text style={styles.col3}></Text>
                  <Text style={[styles.col4, { color: "#C1643F", fontSize: 9, fontFamily: "Helvetica-Bold" }]}>
                    {formatCurrency(emp.totalInformativeReceived)}
                  </Text>
                </View>
              )}
            </View>
            <View style={styles.signatureBlock} wrap={false}>
              <View style={styles.signatureLine} />
              <Text style={styles.signatureLabel}>
                {reportType === "shifts" ? "Firma del contratista" : "Firma del personal"}: {emp.employeeName}
              </Text>
            </View>
          </View>
        ))}

        {/* Resumen del período: nunca partirlo entre páginas (el total quedaría separado de su etiqueta). */}
        <View wrap={false}>
          <View style={styles.divider} />
          <View style={[styles.summaryLine, { marginTop: 4 }]}>
            <Text style={{ fontFamily: "Helvetica-Bold" }}>Total bruto del período</Text>
            <Text style={{ fontFamily: "Helvetica-Bold" }}>{formatCurrency(totalGross)}</Text>
          </View>
          {totalBonuses > 0 && (
            <View style={styles.summaryLine}>
              <Text style={{ color: "#6B8E6B", fontFamily: "Helvetica-Bold" }}>Total bonos del período</Text>
              <Text style={{ color: "#6B8E6B", fontFamily: "Helvetica-Bold" }}>{formatCurrency(totalBonuses)}</Text>
            </View>
          )}
          {totalDiscounts > 0 && (
            <View style={styles.summaryLine}>
              <Text style={{ color: "#B94040", fontFamily: "Helvetica-Bold" }}>Total descuentos del período</Text>
              <Text style={{ color: "#B94040", fontFamily: "Helvetica-Bold" }}>-{formatCurrency(totalDiscounts)}</Text>
            </View>
          )}
          <View style={styles.summaryLine}>
            <Text style={[{ fontFamily: "Helvetica-Bold" }, styles.netPay]}>Total final a pagar</Text>
            <Text style={[{ fontFamily: "Helvetica-Bold", fontSize: 13 }, styles.netPay]}>{formatCurrency(totalNet)}</Text>
          </View>
          {(totalTips > 0 || totalContestBonus > 0) && (
            <>
              {totalTips > 0 && (
                <View style={styles.summaryLine}>
                  <Text style={{ color: "#C1643F", fontSize: 9 }}>Propinas acumuladas del período (valor informativo)</Text>
                  <Text style={{ color: "#C1643F", fontSize: 9 }}>{formatCurrency(totalTips)}</Text>
                </View>
              )}
              {totalContestBonus > 0 && (
                <View style={styles.summaryLine}>
                  <Text style={{ color: "#C1643F", fontSize: 9 }}>Bonos por concurso del período (valor informativo)</Text>
                  <Text style={{ color: "#C1643F", fontSize: 9 }}>{formatCurrency(totalContestBonus)}</Text>
                </View>
              )}
              <View style={[styles.summaryLine, { marginTop: 2 }]}>
                <Text style={{ color: "#A08878", fontSize: 8, fontStyle: "italic" }}>
                  Las propinas y los bonos por concurso se muestran como valor informativo y no se suman al total final.
                </Text>
              </View>
            </>
          )}
        </View>

        <View style={styles.footer}>
          <Text style={styles.footerText}>
            Generado el {new Date().toLocaleDateString("es-CO")} — Nómina Xpress
          </Text>
        </View>
      </Page>
    </Document>
  );
}
