import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { sessionRevocationData } from "@/lib/session-guard";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { logAudit } from "@/lib/audit";
import { newPasswordSchema } from "@/lib/password-policy";
import { clearLoginLock } from "@/lib/login-throttle";
import { forbidden, readJsonBody, unauthorized } from "@/lib/api-response";

const schema = z.object({
  currentPassword: z.string().min(1),
  newPassword: newPasswordSchema,
});

export async function PUT(req: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (session.user.role !== "EMPLOYEE") return forbidden();

  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = schema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const user = await prisma.user.findFirst({
    // Por id de usuario: buscar por empleado, cuando no hay uno vinculado, dejaba el filtro
    // vacío y devolvía al primer usuario del restaurante.
    where: { id: session.user.id, tenantId: session.user.tenantId },
  });
  if (!user) return NextResponse.json({ error: "Usuario no encontrado" }, { status: 404 });

  const valid = await bcrypt.compare(parsed.data.currentPassword, user.passwordHash);
  if (!valid) return NextResponse.json({ error: "Contraseña actual incorrecta" }, { status: 401 });

  const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
  // RN-19: cerrar las sesiones en todos los dispositivos (la UI ya cierra la actual).
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash, ...sessionRevocationData() } });
  // CP-45: una contraseña nueva levanta el bloqueo por intentos fallidos.
  await clearLoginLock(user.username);

  await logAudit(req, session, {
    action: "UPDATE",
    module: "PROFILE",
    entityId: user.id,
    entityLabel: user.username,
    description: `Cambió su propia contraseña`,
  });

  return NextResponse.json({ success: true });
}
