// Canal con Inventory (RN-17, RN-18): el espejo de categorías, los permisos que viajan en la
// sesión y el webhook que avisa de una categoría nueva. Base real; solo se simula la red.

import { jsonRequest, resetDb, seedTenant, type SeededTenant } from "@/test/db"; // primero: fija la base de pruebas
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => { process.env.NEXT_PUBLIC_INVENTARIO_APP_URL = "http://inventario.test"; });
let cookie: () => Promise<{ toString(): string }>;
vi.mock("next/headers", () => ({ cookies: () => cookie() }));

import { prisma } from "@/lib/db";
import { resolveInventoryPermissions } from "@/lib/inventory-permissions";
import { getDailyCategoriesForUI, getMirroredCategories, syncInventoryCategories } from "@/lib/inventory-sync";
import { POST as webhook } from "@/app/api/inventory-permissions/sync/route";

let a: SeededTenant;
let b: SeededTenant;
/** Respuesta del inventario por ruta; sin entrada, la red falla. */
let inventario: Record<string, { status?: number; body?: unknown }>;
const pedidos: Array<{ url: string; cookie: string }> = [];

beforeEach(async () => {
  await resetDb();
  a = await seedTenant("a");
  b = await seedTenant("b");
  inventario = {};
  pedidos.length = 0;
  cookie = async () => ({ toString: () => "s=1" });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: { headers: { Cookie: string } }) => {
    pedidos.push({ url, cookie: init.headers.Cookie });
    const r = inventario[new URL(url).pathname];
    if (!r) throw new Error("sin conexión");
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await prisma.$disconnect();
});

const espejo = (t: SeededTenant, slug: string, name = slug) =>
  prisma.inventoryCategory.create({ data: { tenantId: t.tenantId, slug, name } });
const slugs = async (t: SeededTenant) => (await getMirroredCategories(t.tenantId)).map((c) => c.slug);

describe("Espejo de categorías", () => {
  it("agrega las nuevas, renombra, desactiva las que ya no están y no toca otro restaurante", async () => {
    await espejo(a, "bar", "Bar viejo");
    await espejo(a, "cerrada");
    await espejo(b, "cerrada");
    inventario["/api/inventory-permissions"] = { body: { categories: [{ slug: "bar", name: "Bar" }, { slug: "cocina", name: "Cocina" }, { slug: "", name: "sin slug" }] } };
    expect(await syncInventoryCategories(a.tenantId, "s=1")).toEqual([{ slug: "bar", name: "Bar" }, { slug: "cocina", name: "Cocina" }]);
    expect(await slugs(b)).toEqual(["cerrada"]);
    expect(pedidos).toEqual([{ url: "http://inventario.test/api/inventory-permissions", cookie: "s=1" }]);
  });

  it("si el endpoint nuevo no existe usa el anterior, solo con categorías raíz", async () => {
    inventario["/api/inventory-permissions"] = { status: 404 };
    inventario["/api/categories"] = { body: { categories: [
      { id: "1", name: "Bar", slug: "bar" }, { id: "2", name: "Vinos", slug: "vinos", parentId: "1" }, { id: "3", name: "X", slug: null },
    ] } };
    expect(await syncInventoryCategories(a.tenantId, "s=1")).toEqual([{ slug: "bar", name: "Bar" }]);
  });

  it("[CP-29][NEG] con el inventario caído o respondiendo error conserva lo que había", async () => {
    await espejo(a, "bar");
    expect((await syncInventoryCategories(a.tenantId, "s=1")).map((c) => c.slug)).toEqual(["bar"]);
    inventario = { "/api/inventory-permissions": { status: 500 }, "/api/categories": { status: 500 } };
    expect((await syncInventoryCategories(a.tenantId, "s=1")).map((c) => c.slug)).toEqual(["bar"]);
  });

  it("la página de permisos se abre aunque no se pueda leer la cookie", async () => {
    await espejo(a, "bar");
    inventario["/api/inventory-permissions"] = { body: { categories: [{ slug: "cocina", name: "Cocina" }] } };
    cookie = async () => { throw new Error("fuera de una petición"); };
    expect((await getDailyCategoriesForUI(a.tenantId)).map((c) => c.slug)).toEqual(["bar"]);
    cookie = async () => ({ toString: () => "s=2" });
    expect((await getDailyCategoriesForUI(a.tenantId)).map((c) => c.slug)).toEqual(["cocina"]);
    expect(pedidos.at(-1)!.cookie).toBe("s=2");
  });
});

describe("Permisos de inventario que viajan en la sesión", () => {
  const permisos = (who: keyof SeededTenant["users"], acceso = false) =>
    resolveInventoryPermissions(a.users[who].id, a.tenantId, a.users[who].role, acceso);

  beforeEach(async () => {
    await espejo(a, "bar");
    await espejo(b, "ajena");
  });

  it("con su rol base, ADMIN recibe todas las categorías de su restaurante y ninguna de otro", async () => {
    const p = await permisos("admin");
    expect(p).toContain("inventory:daily:bar:close");
    expect(p.some((k) => k.includes("ajena"))).toBe(false);
  });

  it("[NEG] un rol personalizado lo limita a lo que dice el rol", async () => {
    const rol = await prisma.customRole.create({
      data: { tenantId: a.tenantId, name: "Solo ver", slug: "ver", permissions: JSON.stringify(["inventory:view", "employees:view"]) },
    });
    await prisma.user.update({ where: { id: a.users.admin.id }, data: { customRoleId: rol.id } });
    expect(await permisos("admin")).toEqual(["inventory:view"]);
  });

  it("un empleado no ve inventario; con el acceso activado recibe ver y contar", async () => {
    expect(await permisos("empleado")).toEqual([]);
    expect((await permisos("empleado", true)).sort()).toEqual(["inventory:stock:count", "inventory:view"]);
  });
});

describe("[RN-17] Webhook de categoría nueva", () => {
  const SECRETO = "solo-para-pruebas";
  const cuerpo = (category: unknown = { slug: "postres", name: "Postres" }) => ({ event: "inventory.category.created", category });
  const enviar = (body: unknown, secreto?: string) => {
    const req = jsonRequest("POST", body);
    if (secreto !== undefined) req.headers.set("x-sync-secret", secreto);
    return webhook(req);
  };
  beforeEach(() => vi.stubEnv("NOMINA_SYNC_SECRET", SECRETO));

  it("[CP-28][NEG] sin secreto configurado responde 503; ausente o distinto, 401; y no escribe", async () => {
    await prisma.tenant.delete({ where: { id: b.tenantId } });
    expect((await enviar(cuerpo())).status).toBe(401);
    expect((await enviar(cuerpo(), "corto")).status).toBe(401);
    expect((await enviar(cuerpo(), SECRETO.replace("s", "x"))).status).toBe(401);
    vi.stubEnv("NOMINA_SYNC_SECRET", "");
    expect((await enviar(cuerpo(), "")).status).toBe(503);
    expect(await prisma.inventoryCategory.count({ where: { slug: "postres" } })).toBe(0);
  });

  it("[CP-28][NEG] cuerpo inválido 400; con varios restaurantes 409; sin ninguno 404", async () => {
    const roto = new Request("http://localhost", { method: "POST", body: "{", headers: { "x-sync-secret": SECRETO } });
    expect((await webhook(roto)).status).toBe(400);
    expect((await enviar(cuerpo({ slug: "Con Espacios", name: "X" }), SECRETO)).status).toBe(400);
    expect((await enviar(cuerpo(), SECRETO)).status).toBe(409);
    await resetDb();
    expect((await enviar(cuerpo(), SECRETO)).status).toBe(404);
  });

  it("[CP-28] con un solo restaurante la agrega, y repetirlo la reactiva sin duplicarla", async () => {
    await prisma.tenant.delete({ where: { id: b.tenantId } });
    expect((await enviar(cuerpo(), SECRETO)).status).toBe(200);
    await prisma.inventoryCategory.updateMany({ data: { active: false } });
    expect((await enviar(cuerpo({ slug: "postres", name: "Postres y café" }), SECRETO)).status).toBe(200);
    expect(await getMirroredCategories(a.tenantId)).toEqual([{ slug: "postres", name: "Postres y café" }]);
  });
});
