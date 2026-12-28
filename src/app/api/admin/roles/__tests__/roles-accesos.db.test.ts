// Roles, permisos, acceso a inventario, credenciales, ajustes, avisos y logo contra una
// SQLite real: nadie se sube los permisos y ninguna escritura queda a medias.

import { jsonRequest, resetDb, routeParams, seedTenant, type SeededTenant, type TestSession } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import bcrypt from "bcryptjs";

let session: TestSession | null;
vi.mock("@/lib/auth", () => ({ auth: vi.fn(async () => session) }));

import { prisma } from "@/lib/db";
import { getEffectivePermissions } from "@/lib/get-permissions";
import { PERMISSIONS } from "@/lib/permission-keys";
import { PUT as editarRol } from "../[id]/route";
import { DELETE as quitarPermisos, PUT as guardarPermisos } from "../../users/[id]/permissions/route";
import { PATCH as accesoInventario } from "../../employees/[id]/inventory-access/route";
import { POST as crearAjuste } from "../../pay-adjustments/route";
import { POST as crearFestivo } from "../../holidays/route";
import { DELETE as quitarLogo, POST as subirLogo } from "../../tenant/logo/route";
import { PUT as cambiarClave } from "../../../employee/credentials/route";
import { POST as suscribir } from "../../../employee/push-subscribe/route";

let a: SeededTenant;
let b: SeededTenant;
let roles = 0;
const rol = (permissions: string[], over: { active?: boolean } = {}) => {
  const slug = `rol-${++roles}`;
  return prisma.customRole.create({ data: { tenantId: a.tenantId, name: slug, slug, permissions: JSON.stringify(permissions), ...over } });
};
const asignar = (userId: string, customRoleId: string) => prisma.user.update({ where: { id: userId }, data: { customRoleId } });
const editar = (id: string, data: unknown) => editarRol(jsonRequest("PUT", data), routeParams({ id }));

/** Hace fallar una operación de la base mientras corre `fn`. */
async function conFallo(cuando: string, fn: () => Promise<unknown>) {
  await prisma.$executeRawUnsafe(`CREATE TRIGGER fallo_prueba BEFORE ${cuando} BEGIN SELECT RAISE(ABORT, 'fallo simulado'); END`);
  try {
    await expect(fn()).rejects.toThrow();
  } finally {
    await prisma.$executeRawUnsafe(`DROP TRIGGER fallo_prueba`);
  }
}

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  b = await seedTenant("b");
  session = a.sessionOf("proprietario");
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("[M1] Activar o desactivar un rol respeta el techo de delegación (RN-20)", () => {
  it("[NEG] nadie desactiva el rol que lo limita para recuperar los permisos de su rol base", async () => {
    const limitado = await rol([PERMISSIONS.ROLES_VIEW, PERMISSIONS.ROLES_EDIT]);
    await asignar(a.users.superadmin.id, limitado.id);
    session = a.sessionOf("superadmin");
    expect((await editar(limitado.id, { active: false })).status).toBe(403);
    expect((await getEffectivePermissions(a.users.superadmin.id, a.tenantId)).size).toBe(2);
  });

  it("[NEG] tampoco desactiva el rol de otro si eso le da permisos que quien edita no tiene", async () => {
    const editor = await rol([PERMISSIONS.ROLES_EDIT]);
    const ajeno = await rol([PERMISSIONS.ROLES_EDIT]);
    await asignar(a.users.admin.id, editor.id);
    await asignar(a.users.superadmin.id, ajeno.id);
    session = a.sessionOf("admin");
    expect((await editar(ajeno.id, { active: false })).status).toBe(403);
    expect((await prisma.customRole.findUniqueOrThrow({ where: { id: ajeno.id } })).active).toBe(true);
  });

  it("[NEG] reactivar un rol con más permisos de los que tiene quien edita responde 403", async () => {
    const editor = await rol([PERMISSIONS.ROLES_EDIT]);
    const fuerte = await rol([PERMISSIONS.ROLES_EDIT, PERMISSIONS.EMPLOYEES_DELETE], { active: false });
    await asignar(a.users.admin.id, editor.id);
    await asignar(a.users.empleado.id, fuerte.id);
    session = a.sessionOf("admin");
    expect((await editar(fuerte.id, { active: true })).status).toBe(403);
  });

  it("el propietario puede hacerlo, y quien edita puede con un rol dentro de su techo", async () => {
    const simple = await rol([PERMISSIONS.TIME_ENTRIES_VIEW]);
    await asignar(a.users.empleado.id, simple.id);
    expect((await editar(simple.id, { active: false })).status).toBe(200);
    const editor = await rol([PERMISSIONS.ROLES_EDIT, PERMISSIONS.TIME_ENTRIES_VIEW]);
    await asignar(a.users.admin.id, editor.id);
    session = a.sessionOf("admin");
    expect((await editar(simple.id, { active: true })).status).toBe(200);
  });
});

describe("Permisos individuales: todo o nada", () => {
  const dos = { overrides: [{ permissionKey: PERMISSIONS.TIME_ENTRIES_VIEW, granted: true }, { permissionKey: PERMISSIONS.INVENTORY_VIEW, granted: true }] };
  it("si falla el espejo de inventario, no queda guardado ningún permiso", async () => {
    const id = a.users.empleado.id;
    await conFallo(`UPDATE OF "inventoryAccess" ON "User"`, () => guardarPermisos(jsonRequest("PUT", dos), routeParams({ id })));
    expect(await prisma.userPermission.count({ where: { userId: id } })).toBe(0);
  });
  it("si falla al quitarlos todos, siguen los que había", async () => {
    const id = a.users.empleado.id;
    expect((await guardarPermisos(jsonRequest("PUT", dos), routeParams({ id }))).status).toBe(200);
    await conFallo(`UPDATE OF "inventoryAccess" ON "User"`, () => quitarPermisos(jsonRequest("DELETE", {}), routeParams({ id })));
    expect(await prisma.userPermission.count({ where: { userId: id } })).toBe(2);
  });
});

describe("Acceso a inventario", () => {
  const cambiar = (employeeId: string, inventoryAccess: unknown) =>
    accesoInventario(jsonRequest("PATCH", { inventoryAccess }) as never, routeParams({ id: employeeId }));
  const estado = async () => {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: a.users.empleado.id }, include: { userPermissions: true } });
    return [u.inventoryAccess, u.userPermissions.length];
  };

  it("habilita y quita el acceso con sus dos permisos, y deja auditoría", async () => {
    expect((await cambiar(a.ana.id, true)).status).toBe(200);
    expect(await estado()).toEqual([true, 2]);
    expect((await cambiar(a.ana.id, false)).status).toBe(200);
    expect(await estado()).toEqual([false, 0]);
    expect(await prisma.auditLog.count({ where: { module: "USERS", action: "UPDATE", entityId: a.users.empleado.id } })).toBe(2);
  });

  it("si falla a la mitad no queda el acceso sin sus permisos", async () => {
    await conFallo(`INSERT ON "UserPermission"`, () => cambiar(a.ana.id, true));
    expect(await estado()).toEqual([false, 0]);
  });

  it("[NEG] 401 sin sesión; 403 sin permiso, también si un rol se lo quitó; 404 sin usuario u otro tenant; 400 inválido", async () => {
    expect((await cambiar(a.luis.id, true)).status).toBe(404);
    expect((await cambiar(b.ana.id, true)).status).toBe(404);
    expect((await cambiar(a.ana.id, "sí")).status).toBe(400);
    session = a.sessionOf("admin");
    expect((await cambiar(a.ana.id, true)).status).toBe(403);
    const limitado = await rol([PERMISSIONS.TIME_ENTRIES_VIEW]);
    await asignar(a.users.superadmin.id, limitado.id);
    session = a.sessionOf("superadmin");
    expect((await cambiar(a.ana.id, true)).status).toBe(403);
    session = null;
    expect((await cambiar(a.ana.id, true)).status).toBe(401);
    expect(await estado()).toEqual([false, 0]);
  });
});

describe("Cambiar la contraseña propia desde el portal", () => {
  it("cambia la del usuario de la sesión, aunque no tenga empleado vinculado", async () => {
    const hash = await bcrypt.hash("clave-actual-1", 4);
    await prisma.user.updateMany({ data: { passwordHash: hash } });
    const suelto = await prisma.user.create({ data: { tenantId: a.tenantId, username: "suelto", passwordHash: hash, role: "EMPLOYEE" } });
    session = { user: { id: suelto.id, tenantId: a.tenantId, role: "EMPLOYEE", name: "suelto", username: "suelto", employeeId: null } };
    const res = await cambiarClave(jsonRequest("PUT", { currentPassword: "clave-actual-1", newPassword: "Otra-clave-2026" }));
    expect(res.status).toBe(200);
    const cambiados = (await prisma.user.findMany()).filter((u) => u.passwordHash !== hash).map((u) => u.username);
    expect(cambiados).toEqual(["suelto"]);
  });
});

describe("Ajustes de pago", () => {
  it("[RN-01] un empleado de otro restaurante responde 404 y no guarda nada", async () => {
    const ajuste = { type: "BONUS", amount: 5_000, description: "x", periodStart: "2026-11-01", periodEnd: "2026-11-15" };
    expect((await crearAjuste(jsonRequest("POST", { ...ajuste, employeeId: b.ana.id }))).status).toBe(404);
    expect(await prisma.payAdjustment.count()).toBe(0);
    expect((await crearAjuste(jsonRequest("POST", { ...ajuste, employeeId: a.ana.id }))).status).toBe(201);
  });
});

describe("Festivos", () => {
  const DIA = "2026-11-04";
  it("si falla el recálculo de los turnos, el festivo no queda creado", async () => {
    await prisma.timeEntry.create({ data: { tenantId: a.tenantId, employeeId: a.ana.id, date: DIA, checkIn: new Date(`${DIA}T13:00:00Z`) } });
    await conFallo(`UPDATE OF "isSpecial" ON "TimeEntry"`, () => crearFestivo(jsonRequest("POST", { name: "Aniversario", month: 11, day: 4 })));
    expect(await prisma.holiday.count()).toBe(0);
  });
  it("dos altas simultáneas del mismo festivo anual guardan una sola", async () => {
    const crear = () => crearFestivo(jsonRequest("POST", { name: "Aniversario", month: 11, day: 4 }));
    expect((await Promise.all([crear(), crear()])).map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe("Suscripción a avisos", () => {
  const sub = (endpoint: string) => suscribir(jsonRequest("POST", { endpoint, p256dh: "k", auth: "a" }));
  it("solo acepta los servicios de avisos de los navegadores: el servidor le escribe a esa dirección", async () => {
    session = a.sessionOf("empleado");
    for (const malo of ["http://fcm.googleapis.com/x", "https://169.254.169.254/latest", "https://localhost/x", "https://fcm.googleapis.com.malo.com/x", "https://ejemplo.com/x"]) {
      expect((await sub(malo)).status, malo).toBe(400);
    }
    for (const bueno of ["https://fcm.googleapis.com/fcm/send/1", "https://updates.push.services.mozilla.com/wpush/v2/1", "https://web.push.apple.com/1", "https://wns2-bn3p.notify.windows.com/w/?token=1"]) {
      expect((await sub(bueno)).status, bueno).toBe(200);
    }
    expect(await prisma.pushSubscription.count()).toBe(4);
  });
});

describe("Logo", () => {
  const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const JPG = Buffer.from("ffd8ffe000104a46494600010100000100010000", "hex");
  const archivo = (bytes: Buffer) => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], "logo"));
    return new Request("http://localhost/api", { method: "POST", body: form });
  };
  const ruta = (url: string) => path.join(process.cwd(), "public", url.split("?")[0]);
  afterEach(async () => {
    for (const ext of ["png", "jpg"]) await fs.rm(ruta(`/uploads/${a.tenantId}.${ext}`), { force: true });
  });
  const existe = (url: string) => fs.access(ruta(url)).then(() => true, () => false);

  it("si falla la subida se conserva el anterior; si funciona se reemplaza; quitarlo lo borra", async () => {
    const uno = (await (await subirLogo(archivo(PNG))).json()).logoUrl as string;
    expect(await existe(uno)).toBe(true);

    const falla = vi.spyOn(fs, "writeFile").mockRejectedValueOnce(new Error("disco lleno"));
    await expect(subirLogo(archivo(JPG))).rejects.toThrow("disco lleno");
    falla.mockRestore();
    expect(await existe(uno)).toBe(true);
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: a.tenantId } })).logoUrl).toBe(uno);

    // Mismo formato: mismo archivo. Limpiar «el anterior» no puede borrar el nuevo.
    const dos = (await (await subirLogo(archivo(PNG))).json()).logoUrl as string;
    expect(await existe(dos)).toBe(true);

    const tres = (await (await subirLogo(archivo(JPG))).json()).logoUrl as string;
    expect([await existe(dos), await existe(tres)]).toEqual([false, true]);

    expect((await quitarLogo(jsonRequest("DELETE"))).status).toBe(200);
    expect(await existe(tres)).toBe(false);
    expect((await prisma.tenant.findUniqueOrThrow({ where: { id: a.tenantId } })).logoUrl).toBeNull();
  });
});
