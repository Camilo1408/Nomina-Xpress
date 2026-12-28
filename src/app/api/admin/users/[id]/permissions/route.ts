import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { serialTransaction } from "@/lib/serial-transaction";
import { logAudit } from "@/lib/audit";
import { isValidPermissionKey, PERMISSIONS } from "@/lib/permission-keys";
import { sessionCan } from "@/lib/get-permissions";
import {
  checkTargetChange,
  loadDelegationContext,
  PERMISSION_HOLDER_INCLUDE,
  selfChangeResponse,
} from "@/lib/delegation";
import { forbidden, readJsonBody, unauthorized } from "@/lib/api-response";

/** Overrides del usuario tras aplicar `changes` (upsert por clave) o quitar `removed`. */
function mergeOverrides(
  current: { permissionKey: string; granted: boolean }[],
  changes: { permissionKey: string; granted: boolean }[],
  removed: string[] | "all" = [],
) {
  const map = new Map(current.map((o) => [o.permissionKey, o.granted]));
  if (removed === "all") map.clear();
  else for (const k of removed) map.delete(k);
  for (const c of changes) map.set(c.permissionKey, c.granted);
  return [...map].map(([permissionKey, granted]) => ({ permissionKey, granted }));
}

const upsertSchema = z.object({
  permissionKey: z.string(),
  granted: z.boolean(),
});

const bulkSchema = z.object({
  // Array de {permissionKey, granted} para upsert masivo
  overrides: z.array(upsertSchema),
});

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.USERS_MANAGE_PERMISSIONS))) return forbidden();
  const { id } = await params;

  const user = await prisma.user.findFirst({
    where: { id, tenantId: session.user.tenantId },
    include: {
      userPermissions: { orderBy: { permissionKey: "asc" } },
      customRole: { select: { permissions: true, active: true } },
    },
  });
  if (!user) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json({
    role: user.role,
    customRolePermissions: user.customRole?.active
      ? (JSON.parse(user.customRole.permissions) as string[])
      : null,
    userPermissions: user.userPermissions,
  });
}

export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.USERS_MANAGE_PERMISSIONS))) return forbidden();
  const { id } = await params;
  const { tenantId } = session.user;

  const target = await prisma.user.findFirst({ where: { id, tenantId }, include: PERMISSION_HOLDER_INCLUDE });
  if (!target) return NextResponse.json({ error: "Not found" }, { status: 404 });

  if (target.role === "PROPRIETARY") {
    return NextResponse.json({ error: "No se pueden modificar permisos del PROPRIETARY" }, { status: 403 });
  }
  // RN-20 (CP-47): nadie edita sus propios permisos individuales.
  if (target.id === session.user.id) return selfChangeResponse();

  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = bulkSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const validOverrides = parsed.data.overrides.filter(
    (o) => isValidPermissionKey(o.permissionKey)
  );

  // RN-20 (CP-48): nadie otorga permisos que no tiene ni gestiona a alguien con más.
  const denied = checkTargetChange(
    await loadDelegationContext(session),
    target,
    { ...target, userPermissions: mergeOverrides(target.userPermissions, validOverrides) },
    tenantId,
  );
  if (denied) return denied;

  // Permisos y espejo de inventario juntos: a medias, la pantalla diría una cosa y el
  // usuario tendría otra.
  const inventoryViewOverride = validOverrides.find((o) => o.permissionKey === PERMISSIONS.INVENTORY_VIEW);
  await serialTransaction(tenantId, async (tx) => {
    for (const { permissionKey, granted } of validOverrides) {
      await tx.userPermission.upsert({
        where: { userId_permissionKey: { userId: id, permissionKey } },
        create: { tenantId, userId: id, permissionKey, granted },
        update: { granted },
      });
    }
    // Espejo hacia el toggle "Acceso a Inventario" (Personal): si este guardado
    // incluye un override explícito de "inventory:view", el booleano queda igual
    // de sincronizado sin tener que ir a la otra pantalla a repetir el cambio.
    if (inventoryViewOverride) {
      await tx.user.update({ where: { id }, data: { inventoryAccess: inventoryViewOverride.granted } });
    }
  });

  await logAudit(req, session, {
    action: "UPDATE",
    module: "USERS",
    entityId: id,
    entityLabel: target.username,
    description: `Actualizó ${validOverrides.length} permiso(s) individuales del usuario "@${target.username}"`,
    after: { overrides: validOverrides },
  });

  return NextResponse.json({ success: true });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!(await sessionCan(session, PERMISSIONS.USERS_MANAGE_PERMISSIONS))) return forbidden();
  const { id } = await params;
  const { tenantId } = session.user;

  const target = await prisma.user.findFirst({ where: { id, tenantId }, include: PERMISSION_HOLDER_INCLUDE });
  if (!target) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (target.role === "PROPRIETARY") {
    return NextResponse.json({ error: "No se pueden modificar permisos del PROPRIETARY" }, { status: 403 });
  }
  if (target.id === session.user.id) return selfChangeResponse();

  const schema = z.object({ permissionKey: z.string().optional() });
  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);

  // Quitar un override "denegado" devuelve la clave del rol: también pasa por el techo.
  const removed = parsed.success && parsed.data.permissionKey ? [parsed.data.permissionKey] : "all";
  const denied = checkTargetChange(
    await loadDelegationContext(session),
    target,
    { ...target, userPermissions: mergeOverrides(target.userPermissions, [], removed) },
    tenantId,
  );
  if (denied) return denied;

  // Sin clave se quitan todos. Quitar el de "inventory:view" vuelve al modo Auto, así que
  // el toggle "Acceso a Inventario" también se apaga.
  const permissionKey = parsed.success ? parsed.data.permissionKey : undefined;
  await serialTransaction(tenantId, async (tx) => {
    await tx.userPermission.deleteMany({ where: { userId: id, ...(permissionKey ? { permissionKey } : {}) } });
    if (!permissionKey || permissionKey === PERMISSIONS.INVENTORY_VIEW) {
      await tx.user.update({ where: { id }, data: { inventoryAccess: false } });
    }
  });

  await logAudit(req, session, {
    action: "UPDATE",
    module: "USERS",
    entityId: id,
    entityLabel: target.username,
    description: parsed.success && parsed.data.permissionKey
      ? `Quitó el permiso individual "${parsed.data.permissionKey}" del usuario "@${target.username}"`
      : `Eliminó todos los permisos individuales del usuario "@${target.username}"`,
  });

  return NextResponse.json({ success: true });
}
