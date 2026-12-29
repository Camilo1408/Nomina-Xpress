import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { calculatePayroll } from "@/lib/payroll";
import { fixedItemRefs, inPayrollReportWhere } from "@/lib/employee-history";
import { resolveBonusesForEmployees } from "@/lib/bonus-service";
import { resolveDiscountsForEmployees } from "@/lib/discount-service";
import { clampFinalPay } from "@/lib/discounts";
import { fetchPayrollPeriodData, mapContestBonuses } from "@/lib/payroll-report";
import { buildPayrollBreakdown } from "@/lib/payroll-breakdown";
import { generatePayrollExcel } from "@/lib/excel/payroll-template";
import { loadTenantLogo } from "@/lib/logo-loader";
import { NextResponse } from "next/server";
import { logAudit } from "@/lib/audit";
import { sessionCan } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { forbidden, unauthorized } from "@/lib/api-response";

export async function GET(req: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.PAYROLL_EXPORT_EXCEL))) return forbidden();

  const url = new URL(req.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const employeeId = url.searchParams.get("employeeId");
  const typeParam = url.searchParams.get("type");
  const reportType: "payroll" | "shifts" = typeParam === "shifts" ? "shifts" : "payroll";
  const payType = reportType === "shifts" ? "SHIFT" : "PAYROLL";

  if (!from || !to) {
    return NextResponse.json({ error: "from and to required" }, { status: 400 });
  }

  const tenantId = session.user.tenantId;
  const tenant = await prisma.tenant.findUnique({ where: { id: tenantId } });
  const employees = await prisma.employee.findMany({
    where: { tenantId, payType, ...inPayrollReportWhere(from, to), ...(employeeId ? { id: employeeId } : {}) },
    include: { activePeriods: true },
  });

  const empRefs = fixedItemRefs(employees, from, to);
  const [bonusMap, discountMap] = await Promise.all([
    resolveBonusesForEmployees(tenantId, from, to, empRefs),
    resolveDiscountsForEmployees(tenantId, from, to, empRefs),
  ]);

  const periodData = await fetchPayrollPeriodData(tenantId, from, to, employees.map((e) => e.id));

  const results = employees.map((emp) => {
      const { entries, adjustments, tipDists, contestPayments, rates } = periodData.get(emp.id)!;
      const payroll = calculatePayroll(emp, entries, adjustments, rates);
      const totalTips = Math.round(tipDists.reduce((s, d) => s + Number(d.amount), 0));
      const empBonuses = bonusMap.get(emp.id) ?? { bonuses: [], totalBonuses: 0 };
      const empDiscounts = discountMap.get(emp.id) ?? { discounts: [], totalDiscounts: 0 };
      const netPayWithTips = Math.round(payroll.netPay + totalTips);
      const { contestBonuses, totalContestBonus } = mapContestBonuses(contestPayments);
      // Las propinas NO entran en el total final: son informativas, igual que en
      // el reporte de pantalla. Los bonos de concurso siguen la misma regla.
      const finalPay = clampFinalPay(
        payroll.netPay,
        empBonuses.totalBonuses,
        empDiscounts.totalDiscounts
      );
      return {
        ...payroll,
        totalTips,
        netPayWithTips,
        bonuses: empBonuses.bonuses,
        totalBonuses: empBonuses.totalBonuses,
        discounts: empDiscounts.discounts,
        totalDiscounts: empDiscounts.totalDiscounts,
        finalPay,
        contestBonuses,
        totalContestBonus,
        totalInformativeReceived: finalPay + totalTips + totalContestBonus,
      };
    });

  // Lo mismo, separado por quincena: alimenta las hojas de desglose.
  const breakdown = employees.map((emp) =>
    buildPayrollBreakdown(emp, periodData.get(emp.id)!, bonusMap.get(emp.id)?.byPeriod ?? [], discountMap.get(emp.id)?.byPeriod ?? [])
  );

  const logo = await loadTenantLogo(tenant?.logoUrl);
  const buffer = await generatePayrollExcel(
    { period: { from, to }, employees: results, breakdown },
    tenant?.name ?? "Restaurante",
    tenant?.primaryColor ?? "#C1643F",
    reportType,
    logo
  );

  const fileSlug = reportType === "shifts" ? "turnos" : "nomina";

  await logAudit(req, session, {
    action: "EXPORT",
    module: "PAYROLL",
    description: `Exportó el reporte de ${reportType === "shifts" ? "turnos" : "nómina"} en Excel (${from} a ${to})`,
    after: { format: "EXCEL", reportType, from, to, ...(employeeId ? { employeeId } : {}) },
  });

  return new Response(buffer as unknown as BodyInit, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${fileSlug}-${from}-${to}.xlsx"`,
    },
  });
}
