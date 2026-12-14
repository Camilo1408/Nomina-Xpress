import { prisma } from "@/lib/db";
import Link from "next/link";
import { formatCurrency, todayColombia } from "@/lib/utils";
import { isActiveOn, rateForDate } from "@/lib/employee-history";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Plus, Package } from "lucide-react";
import { EmployeeActions } from "@/components/admin/employees/EmployeeActions";
import { BonusManager } from "@/components/admin/bonuses/BonusManager";
import { DiscountManager } from "@/components/admin/discounts/DiscountManager";
import { requirePagePermission } from "@/lib/require-permission";
import { PERMISSIONS } from "@/lib/permission-keys";

export default async function EmployeesPage() {
  const { session, permissions } = await requirePagePermission(PERMISSIONS.EMPLOYEES_VIEW);
  const tenantId = session.user.tenantId;
  const canAdd = permissions.has(PERMISSIONS.EMPLOYEES_CREATE);
  const canEdit = permissions.has(PERMISSIONS.EMPLOYEES_EDIT);
  const canManageLifecycle = permissions.has(PERMISSIONS.EMPLOYEES_DEACTIVATE);
  const canDelete = permissions.has(PERMISSIONS.EMPLOYEES_DELETE);
  const canBonuses = permissions.has(PERMISSIONS.BONUSES_VIEW);
  const canDiscounts = permissions.has(PERMISSIONS.DISCOUNTS_VIEW);
  const canBonusCreate = permissions.has(PERMISSIONS.BONUSES_CREATE);
  const canBonusEdit = permissions.has(PERMISSIONS.BONUSES_EDIT);
  const canBonusDelete = permissions.has(PERMISSIONS.BONUSES_DELETE);
  const canDiscountCreate = permissions.has(PERMISSIONS.DISCOUNTS_CREATE);
  const canDiscountEdit = permissions.has(PERMISSIONS.DISCOUNTS_EDIT);
  const canDiscountDelete = permissions.has(PERMISSIONS.DISCOUNTS_DELETE);

  const today = todayColombia();
  const rows = await prisma.employee.findMany({
    where: { tenantId },
    include: {
      user: { select: { username: true, inventoryAccess: true } },
      activePeriods: { select: { startDate: true, endDate: true } },
      rates: { select: { effectiveFrom: true, hourlyRateNormal: true, hourlyRateSpecial: true } },
    },
    orderBy: { name: "asc" },
  });
  // RN-22 / RN-23: estado y valor de hora de HOY, calculados desde el historial (una baja o
  // un cambio de valor con fecha futura entran en vigor solos, sin tocar la caché).
  const employees = rows.map((e) => {
    const active = isActiveOn(e.activePeriods, today, e.active);
    const rate = rateForDate(e.rates, today, e);
    const lastEnd = e.activePeriods.reduce<string | null>(
      (max, p) => (p.endDate && (!max || p.endDate > max) ? p.endDate : max),
      null
    );
    const open = e.activePeriods.some((p) => p.endDate === null);
    const nextRate = e.rates
      .filter((r) => r.effectiveFrom > today)
      .sort((x, y) => x.effectiveFrom.localeCompare(y.effectiveFrom))[0];
    return {
      ...e,
      active,
      hourlyRateNormal: rate.hourlyRateNormal,
      hourlyRateSpecial: rate.hourlyRateSpecial,
      /** Baja programada (activo hoy, último día futuro) o fecha de la baja. */
      statusNote: active
        ? !open && lastEnd ? `hasta el ${lastEnd}` : null
        : lastEnd ? `último día: ${lastEnd}` : null,
      rateNote: nextRate ? `${formatCurrency(nextRate.hourlyRateNormal)} desde el ${nextRate.effectiveFrom}` : null,
    };
  });

  const bonusEmployees = employees.map((e) => ({
    id: e.id,
    name: e.name,
    payType: e.payType,
    active: e.active,
  }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-heading font-bold text-[#2C1F15]">Personal</h1>
          <p className="text-sm text-[#7A6358] mt-1">{employees.filter(e => e.active).length} activos</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canBonuses && (
            <BonusManager
              employees={bonusEmployees}
              canCreate={canBonusCreate}
              canEdit={canBonusEdit}
              canDelete={canBonusDelete}
            />
          )}
          {canDiscounts && (
            <DiscountManager
              employees={bonusEmployees}
              canCreate={canDiscountCreate}
              canEdit={canDiscountEdit}
              canDelete={canDiscountDelete}
            />
          )}
          {canAdd && (
            <Link href="/admin/employees/new">
              <Button className="bg-[#C1643F] hover:bg-[#A8522F] text-[#FAF7F2] gap-2">
                <Plus className="w-4 h-4" /> Nuevo personal
              </Button>
            </Link>
          )}
        </div>
      </div>

      <div className="bg-white rounded-lg border border-[#E0D5CA] shadow-[0_1px_3px_rgba(44,31,21,0.08)] overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead>
            <tr className="border-b border-[#E0D5CA] bg-[#C1643F]/8">
              <th className="text-left px-4 py-3 font-semibold text-[#2C1F15]">Nombre</th>
              <th className="text-left px-4 py-3 font-semibold text-[#2C1F15]">Cédula</th>
              <th className="text-left px-4 py-3 font-semibold text-[#2C1F15]">Tipo Pago</th>
              <th className="text-left px-4 py-3 font-semibold text-[#2C1F15]">T. Normal</th>
              <th className="text-left px-4 py-3 font-semibold text-[#2C1F15]">T. Especial</th>
              <th className="text-left px-4 py-3 font-semibold text-[#2C1F15]">Estado</th>
              <th className="text-right px-4 py-3 font-semibold text-[#2C1F15]">Acciones</th>
            </tr>
          </thead>
          <tbody>
            {employees.map((emp, i) => (
              <tr
                key={emp.id}
                className={`border-b border-[#F2EDE6] last:border-0 ${i % 2 === 1 ? "bg-[#F2EDE6]/50" : ""}`}
              >
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    <div>
                      <p className="font-medium text-[#2C1F15]">{emp.name}</p>
                      {emp.user && <p className="text-xs text-[#7A6358]">@{emp.user.username}</p>}
                    </div>
                    {emp.user?.inventoryAccess && (
                      <Badge className="bg-blue-100 text-blue-700 border-0 gap-1 text-[10px]">
                        <Package className="w-2.5 h-2.5" />
                        Inventario
                      </Badge>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3 text-[#7A6358] font-mono">{emp.documentId ?? "—"}</td>
                <td className="px-4 py-3">
                  <Badge
                    className={emp.payType === "SHIFT"
                      ? "bg-[#8B6355]/15 text-[#8B6355] border-0"
                      : "bg-[#C1643F]/15 text-[#C1643F] border-0"
                    }
                  >
                    {emp.payType === "SHIFT" ? "Turnos" : "Nómina"}
                  </Badge>
                </td>
                <td className="px-4 py-3 text-[#2C1F15] font-mono">
                  {formatCurrency(emp.hourlyRateNormal)}
                  {emp.rateNote && <span className="block text-xs text-[#7A6358] font-sans">{emp.rateNote}</span>}
                </td>
                <td className="px-4 py-3 text-[#2C1F15] font-mono">{formatCurrency(emp.hourlyRateSpecial)}</td>
                <td className="px-4 py-3">
                  <Badge
                    className={emp.active
                      ? "bg-[#6B8E6B]/15 text-[#6B8E6B] border-0"
                      : "bg-[#B94040]/10 text-[#B94040] border-0"
                    }
                  >
                    {emp.active ? "Activo" : "Inactivo"}
                  </Badge>
                  {emp.statusNote && <span className="block text-xs text-[#7A6358] mt-1">{emp.statusNote}</span>}
                </td>
                <td className="px-4 py-3 text-right">
                  <EmployeeActions
                    employeeId={emp.id}
                    active={emp.active}
                    canEdit={canEdit}
                    canManageLifecycle={canManageLifecycle}
                    canDelete={canDelete}
                  />
                </td>
              </tr>
            ))}
            {employees.length === 0 && (
              <tr>
                <td colSpan={7} className="px-4 py-12 text-center text-[#7A6358]">
                  No hay personal registrado.{" "}
                  {canAdd && (
                    <Link href="/admin/employees/new" className="text-[#C1643F] hover:underline">
                      Crear el primero
                    </Link>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
