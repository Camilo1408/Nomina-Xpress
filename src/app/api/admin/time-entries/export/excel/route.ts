import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { logAudit } from "@/lib/audit";
import { sessionCan } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { loadTenantLogo } from "@/lib/logo-loader";
import { hoursReportFilename, parseHoursReportParams } from "@/lib/hours-report";
import { fetchHoursReport } from "@/lib/hours-report.server";
import { generateHoursExcel } from "@/lib/excel/hours-template";
import { forbidden, unauthorized } from "@/lib/api-response";

export async function GET(req: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.TIME_ENTRIES_EXPORT))) return forbidden();

  const params = parseHoursReportParams(new URL(req.url).searchParams);
  if (!params.ok) return NextResponse.json({ error: params.error }, { status: 400 });
  const { from, to, employeeId } = params;

  const tenantId = session.user.tenantId;
  const [tenant, report] = await Promise.all([
    prisma.tenant.findUnique({ where: { id: tenantId } }),
    fetchHoursReport(tenantId, params),
  ]);
  const employeeName = employeeId ? report.employees[0]?.name : undefined;

  const buffer = await generateHoursExcel(
    report,
    { from, to },
    tenant?.name ?? "Restaurante",
    tenant?.primaryColor ?? "#C1643F",
    await loadTenantLogo(tenant?.logoUrl)
  );

  await logAudit(req, session, {
    action: "EXPORT",
    module: "TIME_ENTRIES",
    description: `Exportó el reporte de horas en Excel (${from} a ${to}${employeeName ? `, ${employeeName}` : ""})`,
    after: { format: "EXCEL", from, to, employeeId },
  });

  return new Response(buffer as unknown as BodyInit, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${hoursReportFilename({ from, to }, "xlsx", employeeName)}"`,
    },
  });
}
