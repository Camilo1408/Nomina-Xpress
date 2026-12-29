/**
 * Tamaño de página de los listados: nadie puede pedir más de 20 filas de una vez por la URL.
 * Un valor fuera de la lista cae al de por defecto.
 */
export const PAGE_SIZE_OPTIONS = [10, 15, 20] as const;
export const DEFAULT_PAGE_SIZE = 15;

export function resolvePageSize(raw?: string): number {
  const n = Number(raw);
  return (PAGE_SIZE_OPTIONS as readonly number[]).includes(n) ? n : DEFAULT_PAGE_SIZE;
}
