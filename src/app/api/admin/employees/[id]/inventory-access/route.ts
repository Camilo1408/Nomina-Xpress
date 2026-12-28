import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { PERMISSIONS } from "@/lib/permission-keys";
import { serialTransaction } from "@/lib/serial-transaction";
import { logAudit } from "@/lib/audit";
import { sessionCan } from "@/lib/get-permissions";
import { checkTargetChange, loadDelegationContext, PERMISSION_HOLDER_INCLUDE } from "@/lib/delegation";
import { forbidden, readJsonBody, unauthorized } from "@/lib/api-response";

// Claves que este toggle otorga como "baseline operativo" (ver resolveInventoryPermissions
// en auth.ts). Se mantienen como overrides individuales espejo para que la matriz de
// permisos granulares (Auto/Sí/No) refleje el mismo estado sin tener que ir a editarla
// aparte — un solo cambio, visible en ambos lugares.
const MIRRORED_KEYS = [PERMISSIONS.INVENTORY_VIEW, PERMISSIONS.INVENTORY_STOCK_COUNT] as const;

const schema = z.object({ inventoryAccess: z.boolean() });

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth();
  if (!session) return unauthorized();
  // Además del rol base, el permiso efectivo: un rol personalizado puede haberlo quitado.
  if (
    !["SUPERADMIN", "PROPRIETARY"].includes(session.user.role) ||
    !(await sessionCan(session, PERMISSIONS.EMPLOYEES_EDIT))
  ) {
    return forbidden();
  }

  const { id: employeeId } = await params;
  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  }

  const user = await prisma.user.findFirst({
    where: { employeeId, tenantId: session.user.tenantId },
    include: PERMISSION_HOLDER_INCLUDE,
  });

  if (!user) {
    return NextResponse.json(
      { error: "El empleado no tiene cuenta de acceso al sistema" },
      { status: 404 }
    );
  }

  if (user.role === "SUPERADMIN" || user.role === "PROPRIETARY") {
    return NextResponse.json(
      { error: "No se puede modificar el acceso de este rol" },
      { status: 400 }
    );
  }

  const { tenantId } = session.user;
  const { inventoryAccess } = parsed.data;

  // RN-20: encender el acceso otorga estas dos claves; aplica el mismo techo.
  const others = user.userPermissions.filter((p) => !(MIRRORED_KEYS as readonly string[]).includes(p.permissionKey));
  const after = inventoryAccess
    ? [...others, ...MIRRORED_KEYS.map((permissionKey) => ({ permissionKey, granted: true }))]
    : others;
  const denied = checkTargetChange(
    await loadDelegationContext(session),
    user,
    { ...user, userPermissions: after },
    tenantId,
  );
  if (denied) return denied;

  // Espejo en la matriz de permisos individuales: al habilitar, quedan como
  // "Sí" (override explícito); al deshabilitar, se quita el override y vuelve
  // a "Auto" (no revoca un acceso que ya viniera del rol, igual que antes).
  const updated = await serialTransaction(tenantId, async (tx) => {
    if (inventoryAccess) {
      for (const permissionKey of MIRRORED_KEYS) {
        await tx.userPermission.upsert({
          where: { userId_permissionKey: { userId: user.id, permissionKey } },
          create: { tenantId, userId: user.id, permissionKey, granted: true },
          update: { granted: true },
        });
      }
    } else {
      await tx.userPermission.deleteMany({
        where: { userId: user.id, permissionKey: { in: [...MIRRORED_KEYS] } },
      });
    }
    return tx.user.update({
      where: { id: user.id },
      data: { inventoryAccess },
      select: { id: true, inventoryAccess: true },
    });
  });

  await logAudit(req, session, {
    action: "UPDATE",
    module: "USERS",
    entityId: user.id,
    entityLabel: user.username,
    description: `${inventoryAccess ? "Habilitó" : "Quitó"} el acceso a inventario de "@${user.username}"`,
    before: { inventoryAccess: user.inventoryAccess },
    after: { inventoryAccess },
  });

  return NextResponse.json(updated);
}
