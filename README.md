# Nómina Xpress

[![CI](https://github.com/Camilo1408/Nomina-Xpress/actions/workflows/ci.yml/badge.svg)](https://github.com/Camilo1408/Nomina-Xpress/actions/workflows/ci.yml)
[![Licencia: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/licencia-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE.md)

Sistema web de nómina para restaurantes en Colombia. El administrador registra las horas y el
sistema calcula cuánto se le paga a cada persona en la quincena o el mes, con una tarifa distinta
para domingos y festivos.

**[Abrir la demo](https://nomina-xpress.vercel.app)** ·
[Manual de usuario](docs/manual/MANUAL_DE_USUARIO.md) ·
[Documentación técnica](docs/tecnica/DOCUMENTACION_COMPLETA_DEL_PROYECTO.md) ·
[Licencia](#licencia)

![Reporte de nómina con horas, bonos, descuentos, total y propinas por persona](docs/manual/img/12-reporte-nomina.png)

## Demostración

La [demo en línea](https://nomina-xpress.vercel.app) pide usuario y contraseña. Para probar el
sistema completo por tu cuenta, [instálalo en local](#instalación-local): la semilla de
demostración crea usuarios de cada rol y datos de ejemplo.

| Registro de horas | Propinas |
|---|---|
| ![Lista de turnos con entrada, salida, horas y tipo de tarifa](docs/manual/img/06-horas-lista.png) | ![Reparto diario de propinas según las horas de cada persona](docs/manual/img/10-propinas.png) |
| **Horarios** | **Portal del empleado** |
| ![Horario publicado con los turnos de cada persona](docs/manual/img/09-horario-detalle.png) | ![Horario visto por el empleado en su portal](docs/manual/img/24-portal-mi-horario.png) |

## Qué hace

- **Personal:** datos y tarifas de cada empleado. Un cambio de tarifa rige desde la fecha que se indique.
- **Registro de horas:** hasta dos turnos por día, incluidos los que terminan después de medianoche (máximo a las 2:00 a. m.).
- **Domingos y festivos:** el sistema reconoce los festivos nacionales y permite agregar los locales.
- **Propinas:** descuenta el 10 % de menaje y reparte el resto según las horas y el porcentaje de cada persona.
- **Concursos:** reservan una parte de las propinas para premiar resultados.
- **Bonos, descuentos y ajustes:** fijos por quincena o mes, o puntuales para un período.
- **Reportes:** nómina y turnos por período, en pantalla, PDF y Excel.
- **Horarios:** turnos semanales que el empleado ve cuando se publican.
- **Portal del empleado:** cada persona consulta su quincena y su horario, con notificaciones opcionales.
- **Usuarios y auditoría:** roles base, roles personalizados, permisos por persona y registro de las acciones sensibles.

### Qué no calcula

El pago sale de las horas por la tarifa de cada empleado, más bonos, descuentos y ajustes. No
calcula recargo nocturno, horas extra, prestaciones sociales ni seguridad social, y no emite
documentos electrónicos. Las propinas se informan aparte y no se suman al total.

## Modos de uso

| Quién | Dónde entra | Qué hace |
|---|---|---|
| Propietario y administradores | Área de administración (`/admin`) | Registran horas y propinas, arman horarios y generan la nómina, según sus permisos |
| Empleados | Portal (`/portal`) | Consultan su quincena y su horario, y cambian su contraseña |

Cada restaurante tiene su propio despliegue y su propia base de datos. El código es el mismo para
todos y las diferencias se configuran con variables de entorno.

Se puede usar solo o junto con [Inventory Xpress](https://github.com/Camilo1408/Inventory-Xpress),
el sistema de inventario. Con la integración activa, la misma cuenta entra a los dos y los permisos
de inventario se administran desde Nómina. Viene apagada; se configura según
[INTEGRACION_INVENTARIO.md](docs/tecnica/INTEGRACION_INVENTARIO.md).

## Tecnologías

| Área | Herramientas |
|---|---|
| Aplicación | Next.js 16 (App Router), React 19, TypeScript estricto |
| Interfaz | Tailwind CSS v4, shadcn/ui |
| Datos | Prisma 7, SQLite en local y Turso (libSQL) en producción |
| Sesión y validación | NextAuth v5, bcrypt, Zod, React Hook Form |
| Reportes | @react-pdf/renderer y ExcelJS |
| Festivos | date-holidays |
| Logos y notificaciones | Cloudinary y Web Push |
| Pruebas | Vitest, fast-check, Playwright, Stryker |
| Despliegue | Vercel y GitHub Actions |

## Instalación local

Necesitas Node.js 20 o superior y npm.

```bash
# 1. Descargar e instalar dependencias
git clone https://github.com/Camilo1408/Nomina-Xpress.git
cd Nomina-Xpress
npm install

# 2. Configurar variables de entorno
cp .env.example .env.local
#   Para desarrollo local basta con:
#     TURSO_DATABASE_URL="file:./dev.db"
#     NEXTAUTH_SECRET="<32+ chars: openssl rand -base64 32>"
#     NEXTAUTH_URL="http://localhost:3000"

# 3. Crear la base de datos local y el cliente Prisma
npx prisma generate
npx prisma db push          # crea/actualiza el schema en ./dev.db

# 4. Sembrar datos de prueba (elige uno)
npx tsx prisma/seed-local.ts   # demo completa: 5 usuarios y datos de ejemplo
#   o el seed mínimo:
npm run db:seed                # 1 admin + 2 empleados

# 5. Arrancar
npm run dev                    # http://localhost:3000
```

### Usuarios de prueba

Los crea `prisma/seed-local.ts` y son solo para la instalación local. Se entra con el nombre de
usuario, no con el correo.

| Usuario | Contraseña | Rol |
|---|---|---|
| `proprietario` | `proprietario123` | PROPRIETARY (acceso total) |
| `superadmin` | `superadmin123` | SUPERADMIN |
| `admin` | `admin123` | ADMIN |
| `empleado` | `empleado123` | EMPLOYEE |
| `SupervisorDemo` | `Supervisor123` | EMPLOYEE + rol personalizado "Supervisor de turno" |

El seed mínimo (`npm run db:seed`) crea en su lugar `admin`/`admin123` (SUPERADMIN) y
`maria`/`emp123` (EMPLOYEE).

## Comandos

| Comando | Descripción |
|---|---|
| `npm run dev` | Servidor de desarrollo en el puerto 3000 |
| `npm run build` | Build de producción |
| `npm run lint` | ESLint |
| `npm run test` | Pruebas unitarias y de integración |
| `npm run test:coverage` | Pruebas con cobertura |
| `npm run test:e2e` | Pruebas de navegador |
| `npm run test:mutation` | Pruebas de mutación |
| `npx prisma db push` | Aplicar el schema a la base de datos |
| `npx prisma studio` | Explorar la base de datos |
| `npm run docs:screenshots` | Regenerar las capturas del manual |
| `npm run docs:pdf` | Regenerar los PDF desde los `.md` |

## Documentación

| Documento | Contenido |
|---|---|
| [Manual de usuario](docs/manual/MANUAL_DE_USUARIO.md) | Cada función, paso a paso y por rol |
| [Documentación técnica](docs/tecnica/DOCUMENTACION_COMPLETA_DEL_PROYECTO.md) | Arquitectura, base de datos, reglas de negocio y seguridad |
| [Integración con inventario](docs/tecnica/INTEGRACION_INVENTARIO.md) | Contrato de permisos con Inventory Xpress |
| [Despliegues](docs/operacion/DESPLIEGUES.md) | Promoción a clientes y alta de clientes nuevos |
| [Copias de seguridad](docs/operacion/BACKUP.md) | Copias cifradas de Turso y restauración |
| [Versiones](docs/releases/) | Pasos de despliegue de cada entrega |

El Markdown es la fuente de los PDF: tras editar un `.md` del manual o de la documentación
técnica, corre `npm run docs:pdf` antes de confirmar el cambio.

## Licencia

[PolyForm Noncommercial 1.0.0](LICENSE.md). Copyright 2026 Camilo1408.

El código está a la vista, pero no es *open source* en el sentido de la OSI, porque la licencia
limita el uso comercial.

- **Puedes** usarlo, estudiarlo, modificarlo y compartirlo sin fines comerciales: para aprender, en proyectos personales, o en instituciones educativas, entidades públicas y organizaciones benéficas.
- **Al compartirlo**, incluye la licencia y su línea `Required Notice`.
- **No puedes** venderlo, ofrecerlo como servicio de pago ni usarlo para operar un negocio con ánimo de lucro sin un permiso aparte.

Para pedir un permiso comercial, [abre un issue](https://github.com/Camilo1408/Nomina-Xpress/issues).
Este resumen es orientativo; el texto que vale es el de [LICENSE.md](LICENSE.md). Las dependencias
conservan sus propias licencias.
