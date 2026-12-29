// M-08: ninguna ruta entrega ni cambia nada sin sesión, sin el permiso o de otro restaurante.
// Recorre TODAS las rutas del manifiesto con los handlers reales y una SQLite real.

import { resetDb, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));
vi.mock("@/lib/push", () => ({ sendPushNotification: vi.fn(async () => true) }));

import { NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { ALL_PERMISSION_KEYS } from "@/lib/permission-keys";
import { ROUTES, SIN_SESION, type Rol, type RouteEntry } from "@/test/route-manifest";
import { seedRestaurant, type SeededRestaurant } from "@/test/two-restaurants";

const API_DIR = path.resolve(__dirname, "..");
const METODOS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const AJENO = "zz-ajeno";
const QUIEN = { PROPRIETARY: "proprietario", SUPERADMIN: "superadmin", ADMIN: "admin", EMPLOYEE: "empleado" } as const;
const ROLES = Object.keys(QUIEN) as Rol[];

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const cargar = (ruta: string) =>
  import(/* @vite-ignore */ pathToFileURL(path.join(API_DIR, ruta, "route.ts")).href) as Promise<Record<string, Handler>>;

let mio: SeededRestaurant;
let ajeno: SeededRestaurant;
async function sembrar() {
  session = null;
  await resetDb();
  mio = await seedRestaurant("propio");
  ajeno = await seedRestaurant(AJENO);
}
afterAll(async () => {
  await prisma.$disconnect();
});

/** Todo lo guardado, menos la auditoría: igual antes y después si no se escribió nada. */
async function foto() {
  const tablas = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('AuditLog', 'LoginThrottle') ORDER BY name`,
  );
  const datos: Record<string, string[]> = {};
  for (const { name } of tablas) {
    const filas = await prisma.$queryRawUnsafe<unknown[]>(`SELECT * FROM "${name}"`);
    datos[name] = filas.map((f) => JSON.stringify(f, (_k, v) => (typeof v === "bigint" ? Number(v) : v))).sort();
  }
  return datos;
}

async function llamar(clave: string, entrada: RouteEntry, de: SeededRestaurant, cambios: { cuerpo?: string; ids?: Record<string, string> } = {}) {
  const [ruta, method] = clave.split(" ");
  const cuerpo = cambios.cuerpo ?? (entrada.cuerpo ? JSON.stringify(entrada.cuerpo(de)) : undefined);
  const req = new NextRequest(`http://localhost/api/${ruta}?${entrada.query ?? ""}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(cuerpo === undefined ? {} : { body: cuerpo }),
  });
  return (await cargar(ruta))[method](req, { params: Promise.resolve(cambios.ids ?? entrada.ids?.(de) ?? {}) });
}

/** Un SUPERADMIN con un rol personalizado que tiene todos los permisos menos uno. */
async function todosMenos(clave: string): Promise<TestSession> {
  const permissions = JSON.stringify(ALL_PERMISSION_KEYS.filter((k) => k !== clave));
  const rol = await prisma.customRole.upsert({
    where: { tenantId_slug: { tenantId: mio.tenantId, slug: "casi-todo" } },
    create: { tenantId: mio.tenantId, name: "Casi todo", slug: "casi-todo", permissions },
    update: { permissions },
  });
  await prisma.user.update({ where: { id: mio.users.superadmin.id }, data: { customRoleId: rol.id } });
  return mio.sessionOf("superadmin");
}

/** Quién puede usar la ruta en su propio restaurante. */
const autorizado = (e: RouteEntry, r: SeededRestaurant) => r.sessionOf(QUIEN[e.roles?.[0] ?? "PROPRIETARY"]);

const entradas = Object.entries(ROUTES);

describe("manifiesto de rutas", () => {
  it("toda ruta y todo método está declarado, y no sobra ninguno", { timeout: 60_000 }, async () => {
    const rutas = (readdirSync(API_DIR, { recursive: true }) as string[])
      .map((f) => f.replace(/\\/g, "/"))
      .filter((f) => f.endsWith("/route.ts"))
      .map((f) => f.slice(0, -"/route.ts".length));
    const reales: string[] = [];
    for (const ruta of rutas.filter((r) => !(r in SIN_SESION))) {
      const mod = await cargar(ruta);
      reales.push(...METODOS.filter((m) => m in mod).map((m) => `${ruta} ${m}`));
    }
    expect(reales.length).toBeGreaterThan(80);
    expect(Object.keys(ROUTES).sort()).toEqual(reales.sort());
    expect(Object.keys(SIN_SESION).filter((r) => !rutas.includes(r))).toEqual([]);
  });

  it("toda entrada dice quién puede usarla", () => {
    expect(entradas.filter(([, e]) => !e.permiso && !e.roles?.length).map(([k]) => k)).toEqual([]);
  });
});

describe("[NEG] sin sesión, sin permiso o de otro restaurante", () => {
  // Se siembra una sola vez: ninguna de estas peticiones debe escribir, y cada prueba lo comprueba.
  beforeAll(sembrar);
  beforeEach(() => {
    session = null;
  });

  it.each(entradas)("[CP-21] %s: sin sesión responde 401 y no cambia nada", async (clave, e) => {
    const antes = await foto();
    expect((await llamar(clave, e, mio)).status).toBe(401);
    expect(await foto()).toEqual(antes);
  });

  it.each(entradas.filter(([, e]) => e.permiso))("[CP-22] %s: con todos los permisos menos el suyo responde 403", async (clave, e) => {
    session = await todosMenos(e.permiso!);
    const antes = await foto();
    expect((await llamar(clave, e, mio)).status).toBe(403);
    expect(await foto()).toEqual(antes);
  });

  it.each(entradas.filter(([, e]) => e.roles))("[CP-22] %s: los demás roles reciben 403", async (clave, e) => {
    const antes = await foto();
    for (const rol of ROLES.filter((r) => !e.roles!.includes(r))) {
      session = mio.sessionOf(QUIEN[rol]);
      expect((await llamar(clave, e, mio)).status, rol).toBe(403);
    }
    expect(await foto()).toEqual(antes);
  });

  it.each(entradas.filter(([, e]) => e.permiso))("[RN-19] %s: un usuario desactivado recibe 403", async (clave, e) => {
    session = mio.sessionOf("superadmin");
    await prisma.user.update({ where: { id: session.user.id }, data: { active: false, customRoleId: null } });
    const antes = await foto();
    expect((await llamar(clave, e, mio)).status).toBe(403);
    expect(await foto()).toEqual(antes);
  });

  it.each(entradas.filter(([, e]) => e.ids))("[CP-23] %s: lo de otro restaurante no existe", async (clave, e) => {
    session = autorizado(e, mio);
    const antes = await foto();
    const casos = [e.ids!(ajeno)];
    // Con dos parámetros, también un padre propio con un hijo ajeno, y al revés.
    const [propios, ajenos] = [Object.entries(e.ids!(mio)), Object.entries(e.ids!(ajeno))];
    if (propios.length === 2) casos.push(Object.fromEntries([propios[0], ajenos[1]]), Object.fromEntries([ajenos[0], propios[1]]));
    for (const ids of casos) {
      const res = await llamar(clave, e, mio, { ids });
      expect(res.status, JSON.stringify(ids)).toBe(e.idempotente ? 200 : 404);
      expect(await res.text()).not.toContain(AJENO);
    }
    expect(await foto()).toEqual(antes);
  });

  // Cuerpos con el id de un empleado del otro restaurante, sobre recursos propios.
  it.each(entradas.filter(([, e]) => e.cuerpo && JSON.stringify(e.cuerpo({ ana: { id: "id-de-ana" }, ids: {} } as SeededRestaurant)).includes("id-de-ana")))(
    "[CP-24] %s: rechaza un empleado de otro restaurante en el cuerpo",
    async (clave, e) => {
      session = autorizado(e, mio);
      await prisma.contest.updateMany({ data: { status: "ACTIVO" } }); // los resultados solo se cargan en uno activo
      const antes = await foto();
      const res = await llamar(clave, e, mio, { cuerpo: JSON.stringify(e.cuerpo!(ajeno)) });
      expect([400, 404]).toContain(res.status);
      expect(await foto()).toEqual(antes);
    },
  );

  it.each(entradas.filter(([k, e]) => k.endsWith(" GET") && !e.sinTexto))("[RN-13] %s: no muestra nada del otro restaurante", async (clave, e) => {
    session = autorizado(e, mio);
    const res = await llamar(clave, e, mio);
    expect(res.status).toBe(200);
    const texto = await res.text();
    const nombra = (r: SeededRestaurant, nombre: string) => [nombre, r.ana.id, ...Object.values(r.ids)].some((v) => texto.includes(v));
    expect(nombra(ajeno, AJENO)).toBe(false);
    expect(nombra(mio, "propio")).toBe(true); // no pasa en vacío: sí trae lo suyo
  });

  it.each(entradas.filter(([, e]) => e.cuerpo && !e.cuerpoOpcional))("[CP-49] %s: un cuerpo mal formado responde 400", async (clave, e) => {
    session = autorizado(e, mio);
    const antes = await foto();
    expect((await llamar(clave, e, mio, { cuerpo: "{esto no es json" })).status).toBe(400);
    expect(await foto()).toEqual(antes);
  });
});

// Control: sin esto, un identificador mal puesto en el manifiesto haría pasar los 404 de arriba.
describe("quien sí puede llega a lo suyo", () => {
  beforeEach(sembrar);

  it.each(entradas)("%s", async (clave, e) => {
    session = autorizado(e, mio);
    const res = await llamar(clave, e, mio);
    expect([401, 403, 404]).not.toContain(res.status);
    expect(res.status).toBeLessThan(500);
  });
});
