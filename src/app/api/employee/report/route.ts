import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { calculatePayroll } from "@/lib/payroll";
import { resolveBonusesForEmployees } from "@/lib/bonus-service";
import { resolveDiscountsForEmployees } from "@/lib/discount-service";
import { fixedItemRefs } from "@/lib/employee-history";
import { clampFinalPay } from "@/lib/discounts";
import { forbidden, unauthorized } from "@/lib/api-response";

export async function GET(req: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!["EMPLOYEE", "ADMIN"].includes(session.user.role)) return forbidden();

  const employeeId = session.user.employeeId;
  if (!employeeId) {
    return NextResponse.json({ error: "No employee linked" }, { status: 400 });
  }

  const url = new URL(req.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");

  if (!from || !to) {
    return NextResponse.json({ error: "from and to required" }, { status: 400 });
  }

  const tenantId = session.user.tenantId;
  const employee = await prisma.employee.findFirst({
    where: { id: employeeId, tenantId },
    include: { activePeriods: true },
  });

  if (!employee) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const [entries, adjustments, tipDists, rates] = await Promise.all([
    prisma.timeEntry.findMany({ where: { tenantId, employeeId, date: { gte: from, lte: to } } }),
    // Mismo criterio que fetchPayrollPeriodData: el ajuste se ancla en periodStart.
    prisma.payAdjustment.findMany({ where: { tenantId, employeeId, periodStart: { gte: from, lte: to } } }),
    prisma.tipDistribution.findMany({
      where: { tenantId, employeeId, tipEntry: { date: { gte: from, lte: to } } },
      include: { tipEntry: { select: { date: true, totalAmount: true } } },
      orderBy: { tipEntry: { date: "asc" } },
    }),
    // RN-22: cada día se paga con la tarifa vigente en esa fecha.
    prisma.employeeRate.findMany({ where: { tenantId, employeeId, effectiveFrom: { lte: to } } }),
  ]);

  const result = calculatePayroll(employee, entries, adjustments, rates);
  const totalTips = Math.round(tipDists.reduce((s, d) => s + Number(d.amount), 0));
  const tipDistributions = tipDists.map((d) => ({
    date: d.tipEntry.date,
    amount: d.amount,
    hoursWorked: d.hoursWorked,
    tipPercent: d.tipPercent,
  }));

  // Bonos y descuentos aplicados a este empleado en el período (quincena)
  const empRef = fixedItemRefs([employee], from, to);
  const [bonusMap, discountMap] = await Promise.all([
    resolveBonusesForEmployees(tenantId, from, to, empRef),
    resolveDiscountsForEmployees(tenantId, from, to, empRef),
  ]);
  const empBonuses = bonusMap.get(employee.id) ?? { bonuses: [], totalBonuses: 0 };
  const empDiscounts = discountMap.get(employee.id) ?? { discounts: [], totalDiscounts: 0 };
  const netPayWithTips = Math.round(result.netPay + totalTips);

  return NextResponse.json({
    period: { from, to },
    ...result,
    totalTips,
    netPayWithTips,
    bonuses: empBonuses.bonuses,
    totalBonuses: empBonuses.totalBonuses,
    netPayWithBonuses: Math.round(result.netPay + empBonuses.totalBonuses),
    discounts: empDiscounts.discounts,
    totalDiscounts: empDiscounts.totalDiscounts,
    // Las propinas son informativas y NO se suman al total final a pagar.
    netPayWithBonusesAndDiscounts: clampFinalPay(result.netPay, empBonuses.totalBonuses, empDiscounts.totalDiscounts),
    tipDistributions,
  });
}
