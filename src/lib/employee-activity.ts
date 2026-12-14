// RN-23 en el servidor: rechaza horas y turnos en días en que el empleado no estaba activo.

import "server-only";
import { prisma } from "@/lib/db";
import { isActiveOn } from "@/lib/employee-history";

export interface EmployeeDay {
  employeeId: string;
  date: string;
}

/**
 * Devuelve un mensaje de error si alguno de los días cae fuera de los periodos activos de
 * su empleado, o null si todos son válidos. Los empleados de otro tenant se ignoran aquí
 * (cada ruta ya los valida por su lado).
 */
export async function inactiveDaysError(tenantId: string, days: EmployeeDay[]): Promise<string | null> {
  if (days.length === 0) return null;
  const ids = [...new Set(days.map((d) => d.employeeId))];
  const employees = await prisma.employee.findMany({
    where: { tenantId, id: { in: ids } },
    select: { id: true, name: true, active: true, activePeriods: { select: { startDate: true, endDate: true } } },
  });
  const byId = new Map(employees.map((e) => [e.id, e]));
  const bad = days.filter((d) => {
    const e = byId.get(d.employeeId);
    return e ? !isActiveOn(e.activePeriods, d.date, e.active) : false;
  });
  if (bad.length === 0) return null;
  const list = [...new Set(bad.map((d) => `${byId.get(d.employeeId)!.name} (${d.date})`))].join(", ");
  return `El empleado no estaba activo en esa fecha: ${list}.`;
}
