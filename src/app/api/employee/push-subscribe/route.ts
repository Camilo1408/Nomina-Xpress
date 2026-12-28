import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { Session } from "next-auth";
import { forbidden, readJsonBody, unauthorized } from "@/lib/api-response";

// Servicios de avisos de Chrome/Edge/Android, Firefox, Safari y Windows. El servidor le hace
// un POST a esta dirección: aceptar cualquiera permitiría apuntarlo a una red interna.
const PUSH_HOSTS = ["googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];

function isPushEndpoint(value: string): boolean {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url?.protocol === "https:" && PUSH_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith(`.${h}`));
}

const subscribeSchema = z.object({
  endpoint: z.string().refine(isPushEndpoint, "Servicio de avisos no reconocido"),
  p256dh: z.string().min(1),
  auth: z.string().min(1),
});

/** Resolve the real DB user id — handles old JWT tokens that don't carry .id */
async function resolveUserId(session: Session): Promise<string | null> {
  // New tokens have id directly
  if (session.user.id) return session.user.id;
  // Fallback: look up by username (stored in session.user.name)
  if (session.user.name) {
    const user = await prisma.user.findUnique({
      where: { username: session.user.name },
      select: { id: true },
    });
    return user?.id ?? null;
  }
  return null;
}

// POST — register push subscription for current user
export async function POST(req: Request) {
  const session = await auth();
  if (!session) return unauthorized();
  if (!["EMPLOYEE", "ADMIN"].includes(session.user.role)) return forbidden();

  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;
  const body = raw.body;
  const parsed = subscribeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid data", issues: parsed.error.issues }, { status: 400 });
  }

  const userId = await resolveUserId(session as Session);
  if (!userId) return NextResponse.json({ error: "User not found" }, { status: 400 });

  const { endpoint, p256dh, auth: authKey } = parsed.data;
  const tenantId = session.user.tenantId;

  // Upsert by endpoint — same device re-subscribing gets updated
  await prisma.pushSubscription.upsert({
    where: { endpoint },
    update: { p256dh, auth: authKey, userId, tenantId },
    create: { endpoint, p256dh, auth: authKey, userId, tenantId },
  });

  return NextResponse.json({ ok: true });
}

// DELETE — remove push subscription for current user
export async function DELETE() {
  const session = await auth();
  if (!session) return unauthorized();
  if (!["EMPLOYEE", "ADMIN"].includes(session.user.role)) return forbidden();

  const userId = await resolveUserId(session as Session);
  if (!userId) return NextResponse.json({ ok: true }); // nothing to delete

  await prisma.pushSubscription.deleteMany({ where: { userId } });

  return NextResponse.json({ ok: true });
}

// GET — check if current user has an active subscription
export async function GET() {
  const session = await auth();
  if (!session) return unauthorized();
  if (!["EMPLOYEE", "ADMIN"].includes(session.user.role)) return forbidden();

  const userId = await resolveUserId(session as Session);
  if (!userId) return NextResponse.json({ subscribed: false });

  const count = await prisma.pushSubscription.count({ where: { userId } });
  return NextResponse.json({ subscribed: count > 0 });
}
