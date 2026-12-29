// Casos del catálogo del Plan de Calidad que ninguna otra prueba comprobaba.

import { getRequest, resetDb, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

let session: TestSession | null = null;
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ auth: async () => session }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

import { prisma } from "@/lib/db";
import { purgeOldAuditLogs } from "@/lib/audit-retention";
import { clampFinalPay } from "@/lib/discounts";
import { resolvePageSize } from "@/lib/pagination";
import { calculatePayroll } from "@/lib/payroll";
import { BASE_ROLE_PERMISSIONS, PERMISSIONS } from "@/lib/permission-keys";
import { requirePagePermission } from "@/lib/require-permission";
import { GET as miReporte } from "@/app/api/employee/report/route";
import { POST as crearUsuario } from "@/app/api/admin/users/route";
import type { Employee, PayAdjustment, TimeEntry } from "@/generated/prisma";

let a: SeededTenant;
beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  session = null;
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("[CP-20] guardia de las pantallas del panel", () => {
  it("sin sesión, o con una sesión sin restaurante, lleva a /login", async () => {
    await expect(requirePagePermission(PERMISSIONS.TIPS_VIEW)).rejects.toThrow("redirect:/login");
    session = a.sessionOf("proprietario");
    session.user.tenantId = "";
    await expect(requirePagePermission(PERMISSIONS.TIPS_VIEW)).rejects.toThrow("redirect:/login");
  });
  it("[NEG] sin el permiso lleva al panel", async () => {
    session = a.sessionOf("empleado");
    await expect(requirePagePermission(PERMISSIONS.TIPS_VIEW)).rejects.toThrow("redirect:/admin/dashboard");
  });
  it("con el permiso devuelve la sesión y los permisos", async () => {
    session = a.sessionOf("admin");
    const r = await requirePagePermission(PERMISSIONS.TIPS_VIEW);
    expect(r.session).toBe(session);
    expect(r.permissions.has(PERMISSIONS.TIPS_VIEW)).toBe(true);
  });

  // NORMA: toda pantalla nueva de /admin llama a `requirePagePermission`. Estas no lo hacen por un motivo.
  const SIN_GUARDIA_PROPIA: Record<string, string> = {
    "dashboard/page.tsx": "es el destino cuando falta un permiso; el layout exige acceso al panel",
    "my-horario/page.tsx": "muestra lo propio por una API que usa la sesión",
    "my-quincena/page.tsx": "muestra lo propio por una API que usa la sesión",
    "profile/page.tsx": "es el perfil de quien entra",
    "reports/page.tsx": "solo redirige al reporte, que sí la tiene",
    "usuarios/page.tsx": "comprueba a mano: también entra quien puede desbloquear accesos",
  };
  it("toda pantalla del panel la usa, salvo las excepciones declaradas", () => {
    const base = "src/app/admin";
    const paginas = (readdirSync(base, { recursive: true }) as string[]).map((f) => f.replace(/\\/g, "/")).filter((f) => f.endsWith("page.tsx"));
    expect(paginas.length).toBeGreaterThan(20);
    const sin = paginas.filter((f) => !/await requirePagePermission\(/.test(readFileSync(path.join(base, f), "utf8")));
    expect(sin.sort()).toEqual(Object.keys(SIN_GUARDIA_PROPIA).sort());
  });
});

describe("[CP-18][RN-18] lo que está reservado al propietario", () => {
  const RESERVADOS = Object.values(PERMISSIONS).filter((k) => /^(users|roles|audit):/.test(k));
  it("hay permisos reservados que comprobar", () => expect(RESERVADOS.length).toBeGreaterThan(5));
  it.each(["EMPLOYEE", "ADMIN", "SUPERADMIN"])("%s no trae usuarios, roles ni auditoría", (role) => {
    expect(BASE_ROLE_PERMISSIONS[role].filter((k) => (RESERVADOS as string[]).includes(k))).toEqual([]);
  });
  it.each(["EMPLOYEE", "ADMIN"])("%s no da de alta ni retira personal", (role) => {
    expect(BASE_ROLE_PERMISSIONS[role].filter((k) => k.startsWith("employees:"))).toEqual([]);
  });
});

describe("[CP-25][RN-13] el esquema separa los restaurantes", () => {
  // NORMA: un modelo nuevo lleva `tenantId`. Estas son las únicas excepciones y su motivo.
  const SIN_TENANT = {
    Tenant: "es el restaurante",
    ScheduleShift: "hereda el de su Schedule",
    LoginThrottle: "cuenta intentos antes de saber de qué restaurante es el usuario",
  };
  it("todo modelo tiene `tenantId`, salvo las excepciones declaradas", () => {
    const schema = readFileSync("prisma/schema.prisma", "utf8");
    const modelos = [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)];
    expect(modelos.length).toBeGreaterThan(20);
    const sin = modelos.filter(([, , cuerpo]) => !/^\s+tenantId\s+String\s/m.test(cuerpo)).map(([, nombre]) => nombre);
    expect(sin.sort()).toEqual(Object.keys(SIN_TENANT).sort());
  });
});

describe("[CP-27][RN-15] límite de la retención de auditoría", () => {
  it("[LIM] un día más de 6 meses se borra; un día menos se conserva", async () => {
    const hace = (extraDias: number) => {
      const d = new Date();
      d.setMonth(d.getMonth() - 6);
      d.setDate(d.getDate() - extraDias);
      return { tenantId: a.tenantId, username: "u", role: "ADMIN", action: "UPDATE", module: "TIPS", description: String(extraDias), createdAt: d };
    };
    await prisma.auditLog.createMany({ data: [hace(1), hace(-1)] });
    await purgeOldAuditLogs(6);
    expect((await prisma.auditLog.findMany()).map((f) => f.description)).toEqual(["-1"]);
  });
});

describe("[CP-31][RN-13] el portal no obedece a un `employeeId` ajeno", () => {
  it("[NEG] pedir el de un compañero devuelve lo propio", async () => {
    session = a.sessionOf("empleado");
    const rango = { from: "2026-11-01", to: "2026-11-15" };
    const propio = await (await miReporte(getRequest(rango))).json();
    const res = await miReporte(getRequest({ ...rango, employeeId: a.luis.id }));
    expect(res.status).toBe(200);
    const cuerpo = await res.json();
    expect(cuerpo).toEqual(propio);
    expect(JSON.stringify(cuerpo)).not.toContain(a.luis.id);
  });
});

describe("[CP-16][RN-16] claves guardadas", () => {
  it("se guardan con bcrypt de costo 12 y la respuesta no las trae", async () => {
    session = a.sessionOf("proprietario");
    const password = "Clave-de-prueba-77";
    const res = await crearUsuario(
      new Request("http://localhost/api/admin/users", {
        method: "POST",
        body: JSON.stringify({ username: "nuevo-usuario", password, role: "ADMIN" }),
      }),
    );
    expect(res.status).toBe(201);
    const texto = await res.text();
    const { passwordHash } = await prisma.user.findFirstOrThrow({ where: { username: "nuevo-usuario" } });
    expect(bcrypt.getRounds(passwordHash)).toBe(12);
    expect(await bcrypt.compare(password, passwordHash)).toBe(true);
    for (const secreto of [password, passwordHash]) {
      expect(texto).not.toContain(secreto);
      expect(JSON.stringify(await prisma.auditLog.findMany())).not.toContain(secreto);
    }
  });
});

describe("[CP-38] tamaño de página", () => {
  it.each([["10", 10], ["15", 15], ["20", 20], ["100", 15], ["-1", 15], ["abc", 15], [undefined, 15]])(
    "[LIM] pageSize=%s muestra %i filas",
    (raw, esperado) => expect(resolvePageSize(raw)).toBe(esperado),
  );
});

describe("[CP-41][RN-06] nómina en los límites", () => {
  const at = (iso: string) => new Date(`${iso}:00-05:00`);
  const empleado = (tarifa: number) => ({ id: "e", name: "Ana", hourlyRateNormal: tarifa, hourlyRateSpecial: tarifa }) as unknown as Employee;
  const turno = (entra: string, sale: string) =>
    ({ date: entra.slice(0, 10), isSpecial: false, checkIn: at(entra), checkOut: at(sale), checkIn2: null, checkOut2: null }) as unknown as TimeEntry;
  const ajuste = (type: string, amount: number) =>
    ({ id: "x", type, amount, description: "", periodStart: "2026-11-01", periodEnd: "2026-11-15" }) as unknown as PayAdjustment;

  it("sin turnos paga cero, no NaN", () => {
    expect(calculatePayroll(empleado(10_000), [], [])).toMatchObject({ grossPay: 0, netPay: 0, normalHours: 0, rateSegments: [] });
  });
  it("con tarifa 0 paga cero y conserva las horas", () => {
    expect(calculatePayroll(empleado(0), [turno("2026-11-04T08:00", "2026-11-04T16:00")], [])).toMatchObject({ grossPay: 0, normalHours: 8 });
  });
  it("[LIM] 15 horas, y una salida a las 02:00 en punto, se pagan completas", () => {
    expect(calculatePayroll(empleado(10_000), [turno("2026-11-04T08:00", "2026-11-04T23:00")], []).grossPay).toBe(150_000);
    expect(calculatePayroll(empleado(10_000), [turno("2026-11-04T18:00", "2026-11-05T02:00")], []).grossPay).toBe(80_000);
  });
  it("un ajuste de 0 no cambia el pago", () => {
    expect(calculatePayroll(empleado(10_000), [turno("2026-11-04T08:00", "2026-11-04T09:00")], [ajuste("DISCOUNT", 0)]).netPay).toBe(10_000);
  });
  it("[NEG] descuentos mayores que el bruto nunca dejan un pago negativo", () => {
    const { netPay } = calculatePayroll(empleado(10_000), [turno("2026-11-04T08:00", "2026-11-04T09:00")], [ajuste("DISCOUNT", 50_000)]);
    expect(netPay).toBe(-40_000);
    expect(clampFinalPay(netPay, 0, 0)).toBe(0);
  });
});
