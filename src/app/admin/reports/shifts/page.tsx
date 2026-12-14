import { prisma } from "@/lib/db";
import { ReportsClient } from "@/components/admin/reports/ReportsClient";
import { requirePagePermission } from "@/lib/require-permission";
import { PERMISSIONS } from "@/lib/permission-keys";

export default async function ReportsShiftsPage() {
  const { session, permissions } = await requirePagePermission(PERMISSIONS.PAYROLL_VIEW);
  const tenantId = session.user.tenantId;

  // RN-23: también los inactivos, para consultar las quincenas en que trabajaron.
  const employees = (
    await prisma.employee.findMany({
      where: { tenantId, payType: "SHIFT" },
      select: { id: true, name: true, active: true },
      orderBy: [{ active: "desc" }, { name: "asc" }],
    })
  ).map((e) => ({ id: e.id, name: e.active ? e.name : `${e.name} (inactivo)` }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-heading font-bold text-[#2C1F15]">Reportes de Turnos</h1>
        <p className="text-sm text-[#7A6358] mt-1">
          Calcula y exporta el reporte de pago por turnos por período (personal con pago por turnos)
        </p>
      </div>
      <ReportsClient
        employees={employees}
        reportType="shifts"
        canExportPdf={permissions.has(PERMISSIONS.PAYROLL_EXPORT_PDF)}
        canExportExcel={permissions.has(PERMISSIONS.PAYROLL_EXPORT_EXCEL)}
        canAddAdjustment={permissions.has(PERMISSIONS.PAY_ADJUSTMENTS_CREATE)}
        canEditAdjustment={permissions.has(PERMISSIONS.PAY_ADJUSTMENTS_EDIT)}
        canDeleteAdjustment={permissions.has(PERMISSIONS.PAY_ADJUSTMENTS_DELETE)}
        canEditAdjustmentPeriod={permissions.has(PERMISSIONS.PAY_ADJUSTMENTS_EDIT_PERIOD)}
      />
    </div>
  );
}
