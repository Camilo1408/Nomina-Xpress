// Un restaurante con al menos un registro de cada cosa que se puede ver, editar o borrar.
// Todos los nombres llevan la etiqueta: si aparece en una respuesta ajena, es una fuga.

import { seedTenant } from "./db"; // primero: fija la base de pruebas

const INICIO = "2026-11-01";
const FIN = "2026-11-15";
const DIA = "2026-11-03";

export async function seedRestaurant(label: string) {
  const { prisma } = await import("@/lib/db");
  const t = await seedTenant(label);
  const { tenantId, ana } = t;
  const de = { tenantId, employeeId: ana.id };
  const rango = { periodStart: INICIO, periodEnd: FIN };

  // Para el portal: el ADMIN también es una persona de la nómina.
  await prisma.user.update({ where: { id: t.users.admin.id }, data: { employeeId: t.luis.id } });

  const sinCuenta = await prisma.employee.create({
    data: { tenantId, name: `Sin cuenta ${label}`, hourlyRateNormal: 1, hourlyRateSpecial: 1 },
  });

  const horas = await prisma.timeEntry.create({
    data: { ...de, date: DIA, checkIn: new Date(`${DIA}T13:00:00Z`), checkOut: new Date(`${DIA}T21:00:00Z`), notes: `Nota ${label}` },
  });
  const horario = await prisma.schedule.create({
    data: {
      tenantId, name: `Semana ${label}`, weekStart: "2026-11-02", published: true,
      shifts: { create: { employeeId: ana.id, date: DIA, startTime: "08:00", endTime: "16:00" } },
    },
  });
  const ajuste = await prisma.payAdjustment.create({ data: { ...de, ...rango, type: "BONUS", amount: 500, description: `Ajuste ${label}` } });
  const propina = await prisma.tipEntry.create({
    data: {
      tenantId, date: DIA, totalAmount: 1000, menaje: 100, netAmount: 900, ...rango, notes: `Propina ${label}`,
      distributions: { create: { ...de, hoursWorked: 8, tipPercent: 100, effectiveHours: 8, amount: 900 } },
    },
  });
  const fijo = { tenantId, amount: 100, assignmentType: "ALL" };
  const bono = await prisma.bonus.create({ data: { ...fijo, name: `Bono ${label}` } });
  const descuento = await prisma.discount.create({ data: { ...fijo, name: `Descuento ${label}` } });
  const rol = await prisma.customRole.create({ data: { tenantId, name: `Rol ${label}`, slug: `rol-${label}` } });
  const festivo = await prisma.holiday.create({ data: { tenantId, name: `Festivo ${label}`, month: 2, day: 2 } });

  const concurso = await prisma.contest.create({ data: { tenantId, name: `Concurso ${label}`, startDate: INICIO, endDate: FIN } });
  const item = await prisma.contestItem.create({
    data: { tenantId, contestId: concurso.id, name: `Ítem ${label}`, goalValue: 1, percent: 5 },
  });
  const bonoConcurso = await prisma.contestBonus.create({
    data: {
      ...de, ...rango, contestId: concurso.id, contestItemId: item.id, contestName: concurso.name, itemName: item.name,
      goalSnapshot: "1 unidad", criteriaSnapshot: "MAYOR_VALOR", percentSnapshot: 5, tipBaseSnapshot: 1000,
      reservedAmount: 50, resultValue: 2, totalAmount: 50,
    },
  });
  const pago = await prisma.contestBonusPayment.create({
    data: { ...de, ...rango, contestBonusId: bonoConcurso.id, installment: 1, amount: 50 },
  });

  return {
    ...t,
    sinCuenta,
    ids: {
      horas: horas.id, horario: horario.id, ajuste: ajuste.id, propina: propina.id, bono: bono.id, descuento: descuento.id,
      rol: rol.id, festivo: festivo.id, concurso: concurso.id, item: item.id, bonoConcurso: bonoConcurso.id, pago: pago.id,
    },
  };
}

export type SeededRestaurant = Awaited<ReturnType<typeof seedRestaurant>>;
