import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { logAudit } from "@/lib/audit";
import { sessionCan } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { loadTenantLogo } from "@/lib/logo-loader";
import { fitsInPdf, hoursReportFilename, parseHoursReportParams, PDF_TOO_LONG_ERROR } from "@/lib/hours-report";
import { fetchHoursReport } from "@/lib/hours-report.server";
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
  if (!fitsInPdf(report)) return NextResponse.json({ error: PDF_TOO_LONG_ERROR }, { status: 400 });
  const employeeName = employeeId ? report.employees[0]?.name : undefined;

  const { renderToBuffer } = await import("@react-pdf/renderer");
  const { HoursPDF } = await import("@/lib/pdf/hours-template");
  const buffer = await renderToBuffer(
    HoursPDF({
      tenantName: tenant?.name ?? "Restaurante",
      period: { from, to },
      report,
      primaryColor: tenant?.primaryColor ?? "#C1643F",
      logo: await loadTenantLogo(tenant?.logoUrl),
    })
  );

  await logAudit(req, session, {
    action: "EXPORT",
    module: "TIME_ENTRIES",
    description: `Exportó el reporte de horas en PDF (${from} a ${to}${employeeName ? `, ${employeeName}` : ""})`,
    after: { format: "PDF", from, to, employeeId },
  });

  return new Response(buffer as unknown as BodyInit, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${hoursReportFilename({ from, to }, "pdf", employeeName)}"`,
    },
  });
}
