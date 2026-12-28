import bcrypt from "bcryptjs";
import { NextResponse } from "next/server";
import { getClientInfo, recordAudit } from "@/lib/audit";
import {
  checkLock,
  clearThrottle,
  failOpen,
  prismaThrottleStore as store,
  registerFailure,
  throttleKeys,
} from "@/lib/login-throttle";

type Account = { id: string; tenantId: string; username: string; role: string; passwordHash: string };

function tooManyAttempts(lockedMs: number) {
  return NextResponse.json(
    { error: "Demasiados intentos fallidos. Espera unos minutos e inténtalo de nuevo." },
    { status: 429, headers: { "Retry-After": String(Math.ceil(lockedMs / 1000)) } },
  );
}

/**
 * Comprueba la contraseña actual de quien quiere cambiar sus credenciales (CP-45). Usa los
 * mismos contadores que el inicio de sesión: con unos propios, una sesión abierta ajena daría
 * otra ronda de intentos. Devuelve la respuesta de error, o null si la contraseña es correcta.
 */
export async function rejectWrongPassword(req: Request, user: Account, password: string): Promise<NextResponse | null> {
  const { ip, userAgent } = getClientInfo(req);
  const keys = throttleKeys(user.username, ip);

  const remaining = await failOpen("checkLock", () => checkLock(store, keys, new Date()), 0);
  if (remaining > 0) return tooManyAttempts(remaining);

  if (await bcrypt.compare(password, user.passwordHash)) {
    await failOpen("clearThrottle", () => clearThrottle(store, keys), undefined);
    return null;
  }

  const { lockedMs } = await failOpen("registerFailure", () => registerFailure(store, keys, new Date()), { lockedMs: 0 });
  await recordAudit({
    tenantId: user.tenantId,
    userId: user.id,
    username: user.username,
    role: user.role,
    action: "UPDATE",
    module: "PROFILE",
    entityId: user.id,
    entityLabel: user.username,
    description:
      `Intento fallido de cambiar sus credenciales (contraseña actual incorrecta) de @${user.username}` +
      (lockedMs > 0 ? `. Bloqueado ${Math.round(lockedMs / 60_000)} min por intentos fallidos` : ""),
    ip,
    userAgent,
    result: "FAILURE",
  });
  return lockedMs > 0
    ? tooManyAttempts(lockedMs)
    : NextResponse.json({ error: "Contraseña actual incorrecta" }, { status: 401 });
}
