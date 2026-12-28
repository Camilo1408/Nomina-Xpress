// El logo se incrusta en los PDF y Excel. Si no se puede leer, el reporte sale sin logo: un
// archivo perdido no puede impedir que se pague.

import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadTenantLogo } from "../logo-loader";

const nombre = `prueba-logo-loader-${process.pid}.png`;
const archivo = path.join(process.cwd(), "public", "uploads", nombre);
afterEach(async () => {
  vi.unstubAllGlobals();
  await fs.rm(archivo, { force: true });
});

describe("loadTenantLogo", () => {
  it("lee el archivo local sin la versión de la URL, y descarga el remoto", async () => {
    await fs.mkdir(path.dirname(archivo), { recursive: true });
    await fs.writeFile(archivo, "local");
    expect(await loadTenantLogo(`/uploads/${nombre}?v=1`)).toEqual({ data: Buffer.from("local"), format: "png" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("remoto")));
    expect(await loadTenantLogo("https://res.cloudinary.com/x/logo.JPEG")).toEqual({ data: Buffer.from("remoto"), format: "jpg" });
  });

  it("[NEG] sin logo, formato no admitido, archivo perdido o red caída ⇒ null, sin lanzar", async () => {
    expect(await loadTenantLogo(null)).toBeNull();
    expect(await loadTenantLogo("https://x.test/logo.webp")).toBeNull();
    expect(await loadTenantLogo("https://x.test/logo")).toBeNull();
    expect(await loadTenantLogo("/uploads/no-existe.png")).toBeNull();
    expect(await loadTenantLogo("ftp://x.test/logo.png")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
    expect(await loadTenantLogo("https://x.test/logo.png")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("sin red"); }));
    expect(await loadTenantLogo("https://x.test/logo.png")).toBeNull();
  });
});
