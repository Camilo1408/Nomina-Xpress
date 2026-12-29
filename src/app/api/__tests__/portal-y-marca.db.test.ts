// Marca, ajustes de pago, horario y avisos del empleado, y purga de auditoría, contra una
// SQLite real. Lo común: nadie lee ni escribe lo de otro restaurante.

import { getRequest, jsonRequest, resetDb, routeParams, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));
const enviar = vi.hoisted(() => vi.fn());
vi.mock("web-push", () => ({ default: { setVapidDetails: vi.fn(), sendNotification: enviar } }));

import { prisma } from "@/lib/db";
import { sendPushNotification } from "@/lib/push";
import { PERMISSIONS } from "@/lib/permission-keys";
import { GET as verMarca, PUT as guardarMarca } from "../admin/tenant/route";
import { DELETE as quitarLogo, POST as subirLogo } from "../admin/tenant/logo/route";
import { DELETE as borrarAjuste, PUT as editarAjuste } from "../admin/pay-adjustments/[id]/route";
import { PUT as editarEmpleado } from "../admin/employees/[id]/route";
import { GET as verHoras } from "../admin/time-entries/route";
import { GET as purgar } from "../cron/audit-purge/route";
import { DELETE as dejarAvisos, GET as tengoAvisos, POST as suscribir } from "../employee/push-subscribe/route";
import { GET as miHorario } from "../employee/schedule/route";

let a: SeededTenant;
let b: SeededTenant;
beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  b = await seedTenant("b");
  session = a.sessionOf("proprietario");
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  await prisma.$disconnect();
});

describe("Marca del restaurante", () => {
  it("cambia nombre y colores solo del suyo", async () => {
    const res = await guardarMarca(jsonRequest("PUT", { name: "Nuevo", primaryColor: "#112233" }));
    expect(res.status).toBe(200);
    expect(await (await verMarca()).json()).toMatchObject({ id: a.tenantId, name: "Nuevo", primaryColor: "#112233" });
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: b.tenantId } })).name).toBe("Restaurante b");
  });

  it("[CP-33][NEG] color inválido 400; sin permiso 403; sin sesión 401, también en el logo", async () => {
    const formulario = () => new Request("http://localhost", { method: "POST", body: new FormData() });
    expect((await guardarMarca(jsonRequest("PUT", { primaryColor: "rojo" }))).status).toBe(400);
    expect((await subirLogo(formulario())).status).toBe(400);
    for (const [quien, codigo] of [["admin", 403], [null, 401]] as const) {
      session = quien ? a.sessionOf(quien) : null;
      const r = [await verMarca(), await guardarMarca(jsonRequest("PUT", {})), await subirLogo(formulario()), await quitarLogo(jsonRequest("DELETE"))];
      expect(r.map((x) => x.status)).toEqual(Array(4).fill(codigo));
    }
  });

  it("[CP-33][NEG] un logo de más de 2 MB o que no es imagen se rechaza y no se guarda", async () => {
    for (const bytes of [new Uint8Array(2 * 1024 * 1024 + 1), new TextEncoder().encode("<svg onload=alert(1)>")]) {
      const form = new FormData();
      form.set("file", new File([bytes], "logo.png"));
      expect((await subirLogo(new Request("http://localhost", { method: "POST", body: form }))).status).toBe(400);
    }
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: a.tenantId } })).logoUrl).toBeNull();
  });
});

describe("Ajustes de pago", () => {
  const nuevo = (t: SeededTenant) =>
    prisma.payAdjustment.create({
      data: { tenantId: t.tenantId, employeeId: t.ana.id, type: "BONUS", amount: 10_000, description: "Turno extra", periodStart: "2026-11-01", periodEnd: "2026-11-15" },
    });
  const editar = (id: string, over: object = {}) => editarAjuste(jsonRequest("PUT", { type: "DISCOUNT", amount: 5_000, description: "Corregido", ...over }), routeParams({ id }));
  const borrar = (id: string) => borrarAjuste(jsonRequest("DELETE"), routeParams({ id }));

  it("[NEG][RN-01] el de otro restaurante no se edita ni se borra", async () => {
    const ajeno = await nuevo(b);
    expect((await editar(ajeno.id)).status).toBe(404);
    await borrar(ajeno.id);
    expect(await prisma.payAdjustment.findUnique({ where: { id: ajeno.id } })).toEqual(ajeno);
    expect(await prisma.auditLog.count()).toBe(0);
  });

  it("editar y borrar dejan el valor anterior en la auditoría", async () => {
    const { id } = await nuevo(a);
    expect((await editar(id)).status).toBe(200);
    expect(await prisma.payAdjustment.findUnique({ where: { id } })).toMatchObject({ type: "DISCOUNT", amount: 5_000 });
    expect((await borrar(id)).status).toBe(200);
    expect(await prisma.payAdjustment.count()).toBe(0);
    const filas = await prisma.auditLog.findMany({ orderBy: { createdAt: "asc" } });
    expect(filas.map((f) => [f.action, JSON.parse(f.before!).amount])).toEqual([["UPDATE", 10_000], ["DELETE", 5_000]]);
  });

  it("[NEG] monto cero o fechas al revés 400; ADMIN 403; sin sesión 401; y no cambia nada", async () => {
    const original = await nuevo(a);
    expect((await editar(original.id, { amount: 0 })).status).toBe(400);
    expect((await editar(original.id, { periodStart: "2026-11-20" })).status).toBe(400);
    session = a.sessionOf("admin");
    expect([(await editar(original.id)).status, (await borrar(original.id)).status]).toEqual([403, 403]);
    session = null;
    expect([(await editar(original.id)).status, (await borrar(original.id)).status]).toEqual([401, 401]);
    expect(await prisma.payAdjustment.findUnique({ where: { id: original.id } })).toEqual(original);
  });
});

describe("Aislamiento y permisos que no tenían prueba", () => {
  it("[NEG][RN-13] editar un empleado de otro restaurante responde 404 y no cambia su tarifa", async () => {
    const res = await editarEmpleado(
      jsonRequest("PUT", { name: "Ana", hourlyRateNormal: 1, hourlyRateSpecial: 1, tipPercent: 1 }),
      routeParams({ id: b.ana.id }),
    );
    expect(res.status).toBe(404);
    expect(await prisma.employee.findUniqueOrThrow({ where: { id: b.ana.id } })).toMatchObject({ hourlyRateNormal: 10_000, hourlyRateSpecial: 15_000 });
  });

  it("[NEG][RN-14] retirar un permiso surte efecto con la misma sesión abierta", async () => {
    session = a.sessionOf("admin");
    expect((await verHoras(getRequest())).status).toBe(200);
    await prisma.userPermission.create({
      data: { userId: a.users.admin.id, tenantId: a.tenantId, permissionKey: PERMISSIONS.TIME_ENTRIES_VIEW, granted: false },
    });
    expect((await verHoras(getRequest())).status).toBe(403);
  });
});

describe("Mi horario", () => {
  const semana = (weekStart: string, published: boolean, restDay = false) =>
    prisma.schedule.create({
      data: {
        tenantId: a.tenantId, name: "Semana", weekStart, published,
        shifts: {
          create: [a.ana, a.luis].map((e) => ({
            employeeId: e.id, date: weekStart, startTime: restDay ? "00:00" : "08:00", endTime: restDay ? "00:00" : "16:00", restDay,
          })),
        },
      },
    });

  it("[CP-30] muestra el último publicado, solo con sus turnos; el borrador no se ve", async () => {
    await semana("2026-11-02", true);
    await semana("2026-11-09", false);
    session = a.sessionOf("empleado");
    const { schedule } = await (await miHorario()).json();
    expect(schedule.weekStart).toBe("2026-11-02");
    expect(schedule.shifts).toHaveLength(1);
    expect(schedule.shifts[0]).toMatchObject({ employeeId: a.ana.id, startTime: "08:00" });
  });

  it("un día de descanso no muestra horas inventadas", async () => {
    await semana("2026-11-02", true, true);
    session = a.sessionOf("empleado");
    const { schedule } = await (await miHorario()).json();
    expect(schedule.shifts[0]).toMatchObject({ restDay: true, startTime: null, endTime: null });
  });

  it("[NEG] sin sesión 401; otro rol 403; sin empleado o sin horario, nada", async () => {
    session = a.sessionOf("empleado");
    expect(await (await miHorario()).json()).toEqual({ schedule: null });
    session = a.sessionOf("admin");
    expect(await (await miHorario()).json()).toEqual({ schedule: null });
    session = a.sessionOf("superadmin");
    expect((await miHorario()).status).toBe(403);
    session = null;
    expect((await miHorario()).status).toBe(401);
  });
});

describe("Avisos", () => {
  const equipo = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", p256dh: "p", auth: "k" };
  const registrar = () => suscribir(jsonRequest("POST", equipo));

  it("un equipo compartido queda con quien lo registró de último, y al salir deja de recibir", async () => {
    session = a.sessionOf("empleado");
    await registrar();
    expect(await (await tengoAvisos()).json()).toEqual({ subscribed: true });
    session = a.sessionOf("admin");
    await registrar();
    expect((await prisma.pushSubscription.findMany()).map((s) => s.userId)).toEqual([a.users.admin.id]);
    session = a.sessionOf("empleado");
    expect(await (await tengoAvisos()).json()).toEqual({ subscribed: false });
    session = a.sessionOf("admin");
    await dejarAvisos();
    expect(await prisma.pushSubscription.count()).toBe(0);
  });

  it("[NEG] sin sesión 401 y con otro rol 403", async () => {
    for (const [quien, codigo] of [["superadmin", 403], [null, 401]] as const) {
      session = quien ? a.sessionOf(quien) : null;
      expect([(await registrar()).status, (await tengoAvisos()).status, (await dejarAvisos()).status]).toEqual(Array(3).fill(codigo));
    }
  });

  it("un envío fallido devuelve false y no tumba a quien publica", async () => {
    const consola = vi.spyOn(console, "error").mockImplementation(() => {});
    enviar.mockResolvedValueOnce({}).mockRejectedValueOnce({ statusCode: 410 });
    const aviso = { title: "Horario", body: "Publicado" };
    expect(await sendPushNotification(equipo, aviso)).toBe(true);
    expect(enviar).toHaveBeenCalledWith({ endpoint: equipo.endpoint, keys: { p256dh: "p", auth: "k" } }, JSON.stringify(aviso));
    expect(await sendPushNotification(equipo, aviso)).toBe(false);
    consola.mockRestore();
  });
});

describe("[RN-15] Purga de auditoría", () => {
  const llamar = (authorization?: string) => purgar(new Request("http://localhost", { headers: authorization ? { authorization } : {} }));
  const fila = (meses: number) => {
    const createdAt = new Date();
    createdAt.setMonth(createdAt.getMonth() - meses);
    return { tenantId: a.tenantId, username: "u", role: "ADMIN", action: "UPDATE", module: "TIPS", description: `hace ${meses}`, createdAt };
  };

  it("[CP-26] borra solo lo más antiguo que la retención", async () => {
    vi.stubEnv("CRON_SECRET", "solo-para-pruebas");
    await prisma.auditLog.createMany({ data: [fila(7), fila(5), fila(1)] });
    expect(await (await llamar("Bearer solo-para-pruebas")).json()).toMatchObject({ ok: true, deleted: 1, retentionMonths: 6 });
    vi.stubEnv("AUDIT_RETENTION_MONTHS", "3");
    expect(await (await llamar("Bearer solo-para-pruebas")).json()).toMatchObject({ deleted: 1, retentionMonths: 3 });
    expect((await prisma.auditLog.findMany()).map((f) => f.description)).toEqual(["hace 1"]);
  });

  it("[CP-26][NEG] sin el secreto no borra: 401, y 500 si no está configurado", async () => {
    await prisma.auditLog.createMany({ data: [fila(7)] });
    vi.stubEnv("CRON_SECRET", "solo-para-pruebas");
    expect((await llamar()).status).toBe(401);
    expect((await llamar("Bearer otro")).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await llamar("Bearer ")).status).toBe(500);
    expect(await prisma.auditLog.count()).toBe(1);
  });
});
