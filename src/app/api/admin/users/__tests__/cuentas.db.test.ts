// Cuentas contra una SQLite real: perfil propio, credenciales del personal, usuarios del
// portal y roles. Se comprueba lo que queda guardado, no solo la respuesta.

import { jsonRequest, resetDb, routeParams, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));

import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import { PUT as miPerfil } from "../../profile/route";
import { POST as crearAcceso, PUT as cambiarAcceso } from "../../employees/[id]/credentials/route";
import { GET as listarUsuarios, POST as crearUsuario } from "../route";
import { GET as listarRoles, POST as crearRol } from "../../roles/route";
import { DELETE as borrarRol, GET as verRol, PUT as editarRol } from "../../roles/[id]/route";

const ACTUAL = "clave-actual-123";
const NUEVA = "clave-nueva-456";
let a: SeededTenant;
let b: SeededTenant;

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  b = await seedTenant("b");
  await prisma.user.updateMany({ data: { passwordHash: await bcrypt.hash(ACTUAL, 4) } });
  session = a.sessionOf("proprietario");
});
afterAll(async () => {
  await prisma.$disconnect();
});

const usuario = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });
const auditoria = () => prisma.auditLog.findMany({ select: { action: true, module: true, tenantId: true, before: true, after: true, description: true } });

describe("Mi perfil", () => {
  const guardar = (body: unknown) => miPerfil(jsonRequest("PUT", body));

  it("cambia usuario y clave, cierra las otras sesiones y no deja la clave en la auditoría", async () => {
    session = a.sessionOf("superadmin");
    expect((await guardar({ username: "nuevo-nombre", password: NUEVA, currentPassword: ACTUAL })).status).toBe(200);
    const u = await usuario(a.users.superadmin.id);
    expect(u).toMatchObject({ username: "nuevo-nombre", sessionVersion: 1 });
    expect(await bcrypt.compare(NUEVA, u.passwordHash)).toBe(true);
    const filas = await auditoria();
    expect(filas).toHaveLength(1);
    expect(JSON.stringify(filas)).not.toMatch(new RegExp(`${NUEVA}|${ACTUAL}|\\$2`));
  });

  it("[NEG] sin sesión 401; empleado 403; clave actual mala 401; sin cambios, corta o ilegible 400", async () => {
    session = null;
    expect((await guardar({ password: NUEVA, currentPassword: ACTUAL })).status).toBe(401);
    session = a.sessionOf("empleado");
    expect((await guardar({ password: NUEVA, currentPassword: ACTUAL })).status).toBe(403);
    session = a.sessionOf("superadmin");
    expect((await guardar({ password: NUEVA, currentPassword: "otra" })).status).toBe(401);
    expect((await guardar({ currentPassword: ACTUAL })).status).toBe(400);
    expect((await guardar({ password: "corta", currentPassword: ACTUAL })).status).toBe(400);
    expect((await miPerfil(new Request("http://localhost", { method: "PUT", body: "{" }))).status).toBe(400);
    expect((await usuario(a.users.superadmin.id)).sessionVersion).toBe(0);
  });

  it("[NEG] un ADMIN no cambia su nombre de usuario (403) y nadie toma uno ocupado (409)", async () => {
    session = a.sessionOf("admin");
    expect((await guardar({ username: "otro-nombre", currentPassword: ACTUAL })).status).toBe(403);
    session = a.sessionOf("superadmin");
    expect((await guardar({ username: "admin-b", currentPassword: ACTUAL })).status).toBe(409);
    session.user.name = "no-existe";
    expect((await guardar({ password: NUEVA, currentPassword: ACTUAL })).status).toBe(404);
  });
});

describe("Credenciales del personal", () => {
  const crear = (id: string, body: unknown) => crearAcceso(jsonRequest("POST", body), routeParams({ id }));
  const cambiar = (id: string, body: unknown) => cambiarAcceso(jsonRequest("PUT", body), routeParams({ id }));

  it("crea el acceso con la clave cifrada y vinculado al empleado", async () => {
    expect((await crear(a.luis.id, { username: "luis-acceso", password: NUEVA })).status).toBe(201);
    const u = await prisma.user.findUniqueOrThrow({ where: { username: "luis-acceso" } });
    expect(u).toMatchObject({ tenantId: a.tenantId, employeeId: a.luis.id, role: "EMPLOYEE" });
    expect(await bcrypt.compare(NUEVA, u.passwordHash)).toBe(true);
    expect((await crear(a.luis.id, { username: "otro-acceso", password: NUEVA })).status).toBe(409);
  });

  it("[NEG][RN-01] empleado de otro restaurante 404; usuario ocupado 409; inválido 400; sin permiso 403; sin sesión 401", async () => {
    const antes = await prisma.user.count();
    expect((await crear(b.luis.id, { username: "ajeno", password: NUEVA })).status).toBe(404);
    expect((await crear(a.luis.id, { username: "admin-b", password: NUEVA })).status).toBe(409);
    expect((await crear(a.luis.id, { username: "luis-acceso", password: "corta" })).status).toBe(400);
    expect((await cambiar(b.ana.id, { password: NUEVA })).status).toBe(404);
    expect((await cambiar(a.luis.id, { password: NUEVA })).status).toBe(404);
    expect((await cambiar(a.ana.id, {})).status).toBe(400);
    expect((await cambiar(a.ana.id, { role: "SUPERADMIN" })).status).toBe(400);
    expect((await cambiar(a.ana.id, { username: "admin-b" })).status).toBe(409);
    session = a.sessionOf("admin");
    expect((await crear(a.luis.id, { username: "luis-acceso", password: NUEVA })).status).toBe(403);
    expect((await cambiar(a.ana.id, { password: NUEVA })).status).toBe(403);
    session = null;
    expect((await crear(a.luis.id, {})).status).toBe(401);
    expect((await cambiar(a.ana.id, {})).status).toBe(401);
    expect(await prisma.user.count()).toBe(antes);
  });

  it("cambiar usuario, clave o rol cierra las sesiones del empleado", async () => {
    expect((await cambiar(a.ana.id, { username: "ana-nueva", password: NUEVA, role: "ADMIN" })).status).toBe(200);
    const u = await usuario(a.users.empleado.id);
    expect(u).toMatchObject({ username: "ana-nueva", role: "ADMIN", sessionVersion: 1 });
    expect(await bcrypt.compare(NUEVA, u.passwordHash)).toBe(true);
  });

  it("[NEG] no se toca al propietario aunque esté vinculado a un empleado", async () => {
    await prisma.user.update({ where: { id: a.users.proprietario.id }, data: { employeeId: a.luis.id } });
    session = a.sessionOf("superadmin");
    expect((await cambiar(a.luis.id, { password: NUEVA })).status).toBe(403);
    expect((await usuario(a.users.proprietario.id)).sessionVersion).toBe(0);
  });
});

describe("Usuarios del portal", () => {
  const crear = (body: Record<string, unknown>) => crearUsuario(jsonRequest("POST", { username: "gerente", password: NUEVA, role: "ADMIN", ...body }));

  it("la lista trae solo los de su restaurante y nunca la clave", async () => {
    const lista = await (await listarUsuarios()).json();
    expect(lista.map((u: { username: string }) => u.username).sort()).toEqual(["admin-a", "empleado-a", "proprietario-a", "superadmin-a"]);
    expect(JSON.stringify(lista)).not.toContain("passwordHash");
  });

  it("crea con rol personalizado y empleado de su restaurante", async () => {
    const rol = await prisma.customRole.create({ data: { tenantId: a.tenantId, name: "Caja", slug: "caja", permissions: "[]" } });
    expect((await crear({ customRoleId: rol.id, employeeId: a.luis.id })).status).toBe(201);
    expect(await prisma.user.findUniqueOrThrow({ where: { username: "gerente" } })).toMatchObject({
      tenantId: a.tenantId, customRoleId: rol.id, employeeId: a.luis.id, role: "ADMIN",
    });
  });

  it("[NEG][RN-01] no usa rol ni empleado de otro restaurante, ni repite usuario o empleado", async () => {
    const ajeno = await prisma.customRole.create({ data: { tenantId: b.tenantId, name: "Caja", slug: "caja", permissions: "[]" } });
    const antes = await prisma.user.count();
    expect((await crear({ customRoleId: ajeno.id })).status).toBe(400);
    expect((await crear({ employeeId: b.luis.id })).status).toBe(400);
    expect((await crear({ employeeId: a.ana.id })).status).toBe(409);
    expect((await crear({ username: "admin-b" })).status).toBe(409);
    expect((await crear({ role: "PROPRIETARY" })).status).toBe(400);
    session = a.sessionOf("admin");
    expect((await crear({})).status).toBe(403);
    expect((await listarUsuarios()).status).toBe(403);
    session = null;
    expect((await crear({})).status).toBe(401);
    expect((await listarUsuarios()).status).toBe(401);
    expect(await prisma.user.count()).toBe(antes);
  });
});

describe("Roles personalizados", () => {
  const crear = (body: unknown) => crearRol(jsonRequest("POST", body));
  const CAJA = { name: "Caja", slug: "caja", permissions: ["tips:view", "clave:inventada"] };

  it("guarda solo claves que existen, y el slug es único por restaurante", async () => {
    const res = await crear(CAJA);
    expect(res.status).toBe(201);
    expect(JSON.parse((await res.json()).permissions)).toEqual(["tips:view"]);
    expect((await crear(CAJA)).status).toBe(409);
    session = b.sessionOf("proprietario");
    expect((await crear(CAJA)).status).toBe(201);
    expect(await (await listarRoles()).json()).toHaveLength(1);
  });

  it("[NEG][RN-01] el de otro restaurante no se ve, no se edita ni se borra", async () => {
    const { id } = await (await crear(CAJA)).json();
    expect((await (await verRol(jsonRequest("GET"), routeParams({ id }))).json()).name).toBe("Caja");
    session = b.sessionOf("proprietario");
    expect((await verRol(jsonRequest("GET"), routeParams({ id }))).status).toBe(404);
    expect((await editarRol(jsonRequest("PUT", { name: "Robado" }), routeParams({ id }))).status).toBe(404);
    expect((await borrarRol(jsonRequest("DELETE"), routeParams({ id }))).status).toBe(404);
    expect((await prisma.customRole.findUniqueOrThrow({ where: { id } })).name).toBe("Caja");
  });

  it("[NEG] no se borra un rol en uso ni uno del sistema; sin usuarios, sí", async () => {
    const { id } = await (await crear(CAJA)).json();
    const borrar = () => borrarRol(jsonRequest("DELETE"), routeParams({ id }));
    await prisma.user.update({ where: { id: a.users.admin.id }, data: { customRoleId: id } });
    expect((await borrar()).status).toBe(409);
    await prisma.user.update({ where: { id: a.users.admin.id }, data: { customRoleId: null } });
    await prisma.customRole.update({ where: { id }, data: { isSystem: true } });
    expect((await borrar()).status).toBe(403);
    expect((await editarRol(jsonRequest("PUT", { name: "Otro" }), routeParams({ id }))).status).toBe(403);
    await prisma.customRole.update({ where: { id }, data: { isSystem: false } });
    expect((await borrar()).status).toBe(200);
    expect(await prisma.customRole.count()).toBe(0);
  });

  it("[NEG] datos inválidos 400; sin permiso 403; sin sesión 401", async () => {
    const { id } = await (await crear(CAJA)).json();
    const p = routeParams({ id });
    expect((await crear({ ...CAJA, slug: "Con Espacios" })).status).toBe(400);
    expect((await editarRol(jsonRequest("PUT", { name: "x" }), p)).status).toBe(400);
    for (const [quien, codigo] of [["admin", 403], [null, 401]] as const) {
      session = quien ? a.sessionOf(quien) : null;
      const estados = [
        await crear(CAJA), await listarRoles(), await verRol(jsonRequest("GET"), p),
        await editarRol(jsonRequest("PUT", {}), p), await borrarRol(jsonRequest("DELETE"), p),
      ].map((r) => r.status);
      expect(estados).toEqual(Array(5).fill(codigo));
    }
  });
});
