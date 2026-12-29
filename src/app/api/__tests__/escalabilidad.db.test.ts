// Rendimiento y escalabilidad (CP-37, CP-38). NORMA: las consultas de una pantalla o de un
// reporte no crecen con el tamaño del restaurante. Una consulta por empleado (N+1) no se nota
// con 4 personas en local y sí con 40 contra una base remota.

import { resetDb, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import path from "node:path";
import { pathToFileURL } from "node:url";

const consultas = vi.hoisted(() => ({ n: 0 }));
vi.mock("@/lib/db", async (importOriginal) => {
  const { prisma } = await importOriginal<typeof import("@/lib/db")>();
  return {
    prisma: prisma.$extends({
      query: {
        $allOperations({ args, query }) {
          consultas.n++;
          return query(args);
        },
      },
    }),
  };
});
let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));

import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { POST as repartirPropinas } from "../admin/tips/route";
import { ROUTES, type RouteEntry } from "@/test/route-manifest";
import { seedRestaurant, type SeededRestaurant } from "@/test/two-restaurants";

// El tiempo solo se mide a solas (`npm run test:rendimiento`, un paso del CI): con cobertura y
// decenas de archivos en paralelo el cronómetro mediría la carga de la máquina. Meta del plan: 10 s.
const TOPE_MS = Number(process.env.RENDIMIENTO_TOPE_MS ?? 0);

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

let r: SeededRestaurant;
beforeAll(async () => {
  await resetDb();
  r = await seedRestaurant("propio");
});
afterAll(async () => {
  await prisma.$disconnect();
});

/** `cuantos` empleados más, cada uno con 15 días de horas, propina, ajuste, turnos y usuario. */
async function crecer(cuantos: number, prefijo: string) {
  const { tenantId } = r;
  const ids = Array.from({ length: cuantos }, (_, i) => `${prefijo}-${i}`);
  const dias = Array.from({ length: 15 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`);
  await prisma.employee.createMany({
    data: ids.map((id) => ({ id, tenantId, name: `Persona ${id}`, hourlyRateNormal: 7000, hourlyRateSpecial: 12000 })),
  });
  await prisma.user.createMany({
    data: ids.map((id) => ({ tenantId, username: id, passwordHash: "x", role: "ADMIN", employeeId: id })),
  });
  await prisma.timeEntry.createMany({
    data: ids.flatMap((employeeId) => dias.map((date) => ({
      tenantId, employeeId, date, checkIn: new Date(`${date}T13:00:00Z`), checkOut: new Date(`${date}T21:00:00Z`),
    }))),
  });
  await prisma.tipDistribution.createMany({
    data: ids.map((employeeId) => ({
      tenantId, employeeId, tipEntryId: r.ids.propina, hoursWorked: 8, tipPercent: 100, effectiveHours: 8, amount: 10,
    })),
  });
  await prisma.payAdjustment.createMany({
    data: ids.map((employeeId) => ({
      tenantId, employeeId, type: "BONUS", amount: 1, description: "x", periodStart: "2026-11-01", periodEnd: "2026-11-15",
    })),
  });
  await prisma.scheduleShift.createMany({
    data: ids.map((employeeId) => ({ scheduleId: r.ids.horario, employeeId, date: "2026-11-03", startTime: "08:00", endTime: "16:00" })),
  });
  // Apagados: salen en su lista, pero 100 bonos por persona no serían un reporte real.
  for (const lista of [prisma.bonus, prisma.discount] as const) {
    await (lista as typeof prisma.bonus).createMany({ data: ids.map((name) => ({ tenantId, name, amount: 1, active: false })) });
  }
  await prisma.customRole.createMany({ data: ids.map((slug) => ({ tenantId, name: slug, slug })) });
  await prisma.contest.createMany({
    data: ids.map((name) => ({ tenantId, name, startDate: "2026-11-01", endDate: "2026-11-15" })),
  });
}

const GETS = Object.entries(ROUTES).filter(([k]) => k.endsWith(" GET"));

async function medir([clave, e]: [string, RouteEntry]) {
  const ruta = clave.split(" ")[0];
  session = r.sessionOf(e.roles ? "empleado" : "proprietario");
  const mod = (await import(/* @vite-ignore */ pathToFileURL(path.resolve(__dirname, "..", ruta, "route.ts")).href)) as { GET: Handler };
  consultas.n = 0;
  const inicio = performance.now();
  const res = await mod.GET(new NextRequest(`http://localhost/api/${ruta}?${e.query ?? ""}`), { params: Promise.resolve(e.ids?.(r) ?? {}) });
  await res.arrayBuffer();
  expect(res.status, clave).toBe(200);
  return { consultas: consultas.n, ms: performance.now() - inicio };
}

async function repartir(date: string) {
  session = r.sessionOf("proprietario");
  consultas.n = 0;
  const res = await repartirPropinas(new NextRequest("http://localhost/api/admin/tips", {
    method: "POST", body: JSON.stringify({ date, totalAmount: 100_000 }),
  }));
  expect(res.status).toBeLessThan(300);
  return consultas.n;
}

describe("[CP-37] con 100 empleados y 15 días de horas", () => {
  it("[CP-38] ninguna consulta de la API hace más viajes a la base que con 10", async () => {
    await crecer(10, "a");
    const antes: Record<string, number> = {};
    for (const g of GETS) antes[g[0]] = (await medir(g)).consultas;

    await crecer(90, "b");
    const despues: Record<string, number> = {};
    const lentas: string[] = [];
    for (const g of GETS) {
      const m = await medir(g);
      despues[g[0]] = m.consultas;
      if (TOPE_MS && m.ms > TOPE_MS) lentas.push(`${g[0]}: ${Math.round(m.ms)} ms`);
    }
    expect(Object.values(antes).every((n) => n > 0)).toBe(true); // el contador cuenta
    expect(despues).toEqual(antes);
    expect(lentas).toEqual([]);
    // Al final: repartir agrega un día con propinas, y el impacto de un concurso sí crece por día.
    const cien = await repartir("2026-11-04");
    await prisma.timeEntry.deleteMany({ where: { date: "2026-11-05", employeeId: { startsWith: "b-" } } });
    expect(await repartir("2026-11-05")).toBe(cien);
  }, 240_000);
});
