# Reporte de horas (PDF y Excel) — Diseño

Fecha: 2026-12-28 · Rama: `feat/reporte-horas` · Estado: aprobado por el propietario

## Objetivo

Descargar desde Registro de Horas los turnos trabajados por cada empleado, con las fechas y el
empleado del filtro aplicado: entrada y salida por día, los dos turnos si fue partido, total de
horas y si el día fue domingo o festivo. El Reporte de Turnos no servía: solo trae dinero.

## Decisiones

- **PDF y Excel.** Sin valores en dinero.
- Trae todos los registros del rango, no solo la página visible, e incluye a los retirados.
- **PDF:** una hoja por empleado, días del más antiguo al más reciente, totales y firma.
- **Excel:** hoja Resumen (una fila por empleado) y Detalle por día (una fila por empleado y día,
  sin subtotales, para que los filtros funcionen). Las horas son valores sumables, no texto.
- **Tipo de día:** Normal, Domingo o Festivo con su nombre. Manda `TimeEntry.isSpecial`, que es con
  lo que se paga; el calendario solo le pone nombre.
- Un turno sin salida se muestra como «Sin salida», no suma y se avisa.
- **Permiso nuevo** `time_entries:export`, para los dos formatos. Lo tienen PROPRIETARY,
  SUPERADMIN y ADMIN; en los roles personalizados se activa en Roles.
- Rango máximo de 366 días y, en PDF, 4.000 filas (empleado y día): más allá se ofrece el Excel. Sin registros, los botones quedan desactivados.

## Componentes

- `src/lib/hours-report.ts`: agrupación, tipo de día, validación de filtros y nombre del archivo (puro).
- `src/lib/hours-report.server.ts`: dos consultas, sin importar cuántos empleados haya.
- `src/lib/pdf/hours-template.tsx` y `src/lib/excel/hours-template.ts`: los documentos.
- `src/app/api/admin/time-entries/export/{pdf,excel}/route.ts`: permiso, auditoría y descarga.
- `src/components/admin/time-entries/HoursReportButtons.tsx`: los botones.

No cambia la base de datos.
