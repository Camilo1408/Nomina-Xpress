// RN-14 y RN-20 contra usuarios guardados de verdad. Las pruebas de mutación mostraron que
// se podía ignorar un permiso retirado, o el rol de otro restaurante, sin que nada fallara.

import { resetDb, seedTenant, type SeededTenant } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import {
  buildDelegationContext, checkTargetChange, grantAboveResponse, loadDelegationContext, selfChangeResponse, ungrantable,
} from "@/lib/delegation";
import { getEffectivePermissions, getSessionPermissions, hasPermission, resolvePermissionsSync, sessionCan } from "@/lib/get-permissions";
import { ALL_PERMISSION_KEYS, BASE_ROLE_PERMISSIONS, PERMISSION_LABELS, PERMISSIONS } from "@/lib/permission-keys";
import { isTokenStillValid } from "@/lib/session-guard";

const { TIPS_VIEW, SCHEDULES_VIEW, PAYROLL_VIEW } = PERMISSIONS;
const DIARIO = "inventory:daily:cocina:open";
let a: SeededTenant;

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
});
afterAll(async () => {
  await prisma.$disconnect();
});

const permisos = async (who: keyof SeededTenant["users"]) => [...(await getEffectivePermissions(a.users[who].id, a.tenantId))].sort();
const override = (userId: string, permissionKey: string, granted: boolean) =>
  prisma.userPermission.create({ data: { tenantId: a.tenantId, userId, permissionKey, granted } });
let n = 0;
async function rol(userId: string, claves: string[], over: { active?: boolean; tenantId?: string } = {}) {
  const slug = `rol-${++n}`;
  const r = await prisma.customRole.create({
    data: { tenantId: a.tenantId, name: slug, slug, permissions: JSON.stringify(claves), ...over },
  });
  await prisma.user.update({ where: { id: userId }, data: { customRoleId: r.id } });
}

describe("[RN-14] permisos efectivos de un usuario guardado", () => {
  it("[CP-19] un permiso individual agrega y otro retira sobre el rol base", async () => {
    const { empleado, superadmin } = a.users;
    await override(empleado.id, TIPS_VIEW, true);
    expect(await permisos("empleado")).toEqual([...BASE_ROLE_PERMISSIONS.EMPLOYEE, TIPS_VIEW].sort());
    expect(await hasPermission(empleado.id, a.tenantId, TIPS_VIEW)).toBe(true);
    expect(await hasPermission(empleado.id, a.tenantId, PAYROLL_VIEW)).toBe(false);

    expect(await permisos("superadmin")).toContain(TIPS_VIEW);
    await override(superadmin.id, TIPS_VIEW, false);
    expect(await permisos("superadmin")).toEqual(BASE_ROLE_PERMISSIONS.SUPERADMIN.filter((k) => k !== TIPS_VIEW).sort());
  });

  it("[CP-19][NEG] el rol personalizado reemplaza al base y descarta claves que no existen", async () => {
    await rol(a.users.admin.id, [TIPS_VIEW, "clave:inventada"]);
    expect(await permisos("admin")).toEqual([TIPS_VIEW]);
    const u = { role: "ADMIN", customRole: { permissions: JSON.stringify([TIPS_VIEW, "clave:inventada"]), active: true, tenantId: "t" } };
    expect([...resolvePermissionsSync(u, "t")]).toEqual([TIPS_VIEW]);
  });

  it("[CP-19][NEG] un rol de otro restaurante o un rol base desconocido no dan permisos", async () => {
    const b = await seedTenant("b");
    await rol(a.users.empleado.id, [PAYROLL_VIEW], { tenantId: b.tenantId });
    expect(await permisos("empleado")).toEqual([...BASE_ROLE_PERMISSIONS.EMPLOYEE].sort());
    const ajeno = { role: "EMPLOYEE", customRole: { permissions: JSON.stringify([PAYROLL_VIEW]), active: true, tenantId: "b" } };
    expect(resolvePermissionsSync(ajeno, "a").has(PAYROLL_VIEW)).toBe(false);

    await prisma.user.update({ where: { id: a.users.empleado.id }, data: { role: "INVENTADO", customRoleId: null } });
    expect(await permisos("empleado")).toEqual([]);
    expect([...resolvePermissionsSync({ role: "INVENTADO" }, "a")]).toEqual([]);
  });
});

describe("[RN-14] permisos de la sesión", () => {
  it("con una sesión completa son los del usuario guardado", async () => {
    const s = a.sessionOf("admin");
    expect([...(await getSessionPermissions(s))].sort()).toEqual(await permisos("admin"));
    await override(s.user.id, TIPS_VIEW, false);
    expect(await sessionCan(s, TIPS_VIEW)).toBe(false);
  });

  // Prisma ignora un filtro `undefined`: sin esta guardia, una sesión sin restaurante
  // recibiría los permisos del usuario sin comprobar a cuál pertenece.
  it("[NEG] una sesión nula o incompleta no tiene ninguno, aunque el usuario exista", async () => {
    const { id, tenantId } = a.sessionOf("proprietario").user;
    for (const s of [null, {}, { user: {} }, { user: { id } }, { user: { id, tenantId: null } }, { user: { tenantId } }]) {
      expect([...(await getSessionPermissions(s))], JSON.stringify(s)).toEqual([]);
      expect(await sessionCan(s, TIPS_VIEW)).toBe(false);
    }
  });
});

describe("[RN-20] techo de delegación cargado de la base", () => {
  const cargar = (who: keyof SeededTenant["users"]) => loadDelegationContext(a.sessionOf(who));

  it("[NEG] el techo es el rol personalizado más los permisos individuales, no el rol base", async () => {
    await rol(a.users.admin.id, [TIPS_VIEW]);
    await override(a.users.admin.id, SCHEDULES_VIEW, true);
    const ctx = await cargar("admin");
    expect([...ctx.grantable].sort()).toEqual([TIPS_VIEW, SCHEDULES_VIEW].sort());
    expect(ungrantable(ctx, [DIARIO])).toEqual([DIARIO]);
    await prisma.userPermission.updateMany({ data: { granted: false } });
    expect(ungrantable(await cargar("admin"), [SCHEDULES_VIEW])).toEqual([SCHEDULES_VIEW]);
  });

  it("con el rol personalizado apagado o de otro restaurante vuelve a regir el rol base", async () => {
    await rol(a.users.admin.id, [TIPS_VIEW], { active: false });
    expect([...(await cargar("admin")).grantable].sort()).toEqual([...BASE_ROLE_PERMISSIONS.ADMIN].sort());
    const ajeno = { permissions: "[]", active: true, tenantId: "b" };
    expect(ungrantable(buildDelegationContext({ id: "x", role: "ADMIN", customRole: ajeno }, "a"), [DIARIO])).toEqual([]);
  });

  it("[NEG] sin usuario, o con uno desactivado, no se delega nada", async () => {
    const s = a.sessionOf("superadmin");
    const nada = await loadDelegationContext({ user: { ...s.user, id: undefined } });
    expect(nada).toMatchObject({ actorId: null, isOwner: false, anyDailyCategory: false });
    await prisma.user.update({ where: { id: s.user.id }, data: { active: false } });
    const off = await cargar("superadmin");
    expect(off).toMatchObject({ actorId: s.user.id, anyDailyCategory: false });
    expect(ungrantable(off, [TIPS_VIEW, DIARIO])).toEqual([TIPS_VIEW, DIARIO]);
  });

  it("el PROPRIETARY gestiona a cualquiera, incluso con claves del inventario", async () => {
    const ctx = await cargar("proprietario");
    expect(ctx.anyDailyCategory).toBe(true);
    const conTodo = { role: "EMPLOYEE", userPermissions: [DIARIO, ...ALL_PERMISSION_KEYS].map((k) => ({ permissionKey: k, granted: true })) };
    expect(checkTargetChange(ctx, conTodo, conTodo, a.tenantId)).toBeNull();
  });

  it("el error nombra hasta cinco permisos y dice cuántos faltan", async () => {
    const error = async (n: number) => (await grantAboveResponse(ALL_PERMISSION_KEYS.slice(0, n)).json()).error as string;
    const cinco = ALL_PERMISSION_KEYS.slice(0, 5).map((k) => PERMISSION_LABELS[k]).join(", ");
    expect(await error(5)).toBe(`No puedes otorgar permisos que tú no tienes (${cinco})`);
    expect(await error(7)).toBe(`No puedes otorgar permisos que tú no tienes (${cinco} y 2 más)`);
    expect((await selfChangeResponse().json()).error).toMatch(/tu propio rol/);
  });
});

describe("[RN-19] versión de la sesión", () => {
  it("[NEG] una versión que no es número no vale, aunque coincida", () => {
    expect(isTokenStillValid(null, { active: true, sessionVersion: 0 })).toBe(false);
    expect(isTokenStillValid(undefined, { active: true, sessionVersion: 0 })).toBe(true);
  });
});
