// Domain services: business rules that span entities and don't belong to a single one.
// Catálogo de períodos de los filtros: arma cuatrimestres y meses a partir de lo que dicen los eventos.
import { Period } from "../entities/period.entity";

// Los tableros hablan en hora de Argentina; los eventos se guardan en UTC.
export const ARGENTINA_TZ = "America/Argentina/Buenos_Aires";

export const MONTH_LABELS = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

// "2026-2C" → posición cronológica; null si el id no tiene formato AAAA-1C / AAAA-2C.
function quarterOrder(id: string): number | null {
  const match = /^(\d{4})-([12])C$/.exec(id);
  return match ? Number(match[1]) * 2 + Number(match[2]) : null;
}

function toPeriods(ids: string[], kind: Period["kind"]): Period[] {
  return ids.map((id, index) => ({ id, label: id, kind, index }));
}

// "2026-11" → "Nov 2026", el id que usa el catálogo de períodos; null si no tiene ese formato.
export function monthIdFromYm(ym: string): string | null {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(ym);
  return match ? `${MONTH_LABELS[Number(match[2]) - 1]} ${match[1]}` : null;
}

// Año y mes (hora de Argentina) del instante dado.
function argentinaYearMonth(now: Date): { year: number; month: number } {
  const [year, month] = now.toLocaleDateString("en-CA", { timeZone: ARGENTINA_TZ }).split("-");
  return { year: Number(year), month: Number(month) };
}

// Cuatrimestre en curso según la fecha: ago–dic = 2C, mar–jul = 1C, ene–feb = 2C del año anterior.
export function currentQuarterId(now: Date): string {
  const { year, month } = argentinaYearMonth(now);
  if (month >= 8) return `${year}-2C`;
  if (month >= 3) return `${year}-1C`;
  return `${year - 1}-2C`;
}

export function currentMonthYm(now: Date): string {
  const { year, month } = argentinaYearMonth(now);
  return `${year}-${String(month).padStart(2, "0")}`;
}

// Cuatrimestres ordenados y sin repetir; los ids con otro formato se descartan. Sin ninguno
// (base vacía) se devuelve el cuatrimestre actual para que el filtro tenga una opción válida.
export function buildQuarterCatalog(ids: string[], now: Date): Period[] {
  const valid = [...new Set(ids)]
    .map((id) => ({ id, order: quarterOrder(id) }))
    .filter((quarter): quarter is { id: string; order: number } => quarter.order !== null)
    .sort((a, b) => a.order - b.order)
    .map((quarter) => quarter.id);

  return toPeriods(valid.length > 0 ? valid : [currentQuarterId(now)], "quarter");
}

// Meses (AAAA-MM) ordenados y sin repetir, con el id "Ago 2026". Sin ninguno devuelve el mes actual.
export function buildMonthCatalog(yms: string[], now: Date): Period[] {
  const valid = [...new Set(yms)].filter((ym) => monthIdFromYm(ym) !== null).sort();
  const ids = (valid.length > 0 ? valid : [currentMonthYm(now)]).map((ym) => monthIdFromYm(ym) as string);

  return toPeriods(ids, "month");
}

// Hasta `size` períodos consecutivos que terminan en `endIndex`: la ventana de las series de los gráficos.
export function periodWindow(periods: Period[], endIndex: number, size: number): Period[] {
  return periods.slice(Math.max(0, endIndex - size + 1), endIndex + 1);
}

// Meses (AAAA-MM) desde `firstYm` hasta el mes actual inclusive, con el id "Ago 2026" (DASHBOARD_FIRST_MONTH). Si
// `firstYm` es inválido o futuro, devuelve sólo el mes actual.
export function buildMonthRange(firstYm: string, now: Date): Period[] {
  const current = currentMonthYm(now);
  const yms: string[] = [];

  if (monthIdFromYm(firstYm) !== null && firstYm <= current) {
    let [year, month] = firstYm.split("-").map(Number);
    for (;;) {
      const ym = `${year}-${String(month).padStart(2, "0")}`;
      yms.push(ym);
      if (ym === current) break;
      month++;
      if (month > 12) {
        month = 1;
        year++;
      }
    }
  }

  return buildMonthCatalog(yms, now);
}

// Id de cuatrimestre de un período de Gestión Académica: { anio: 2026, numero: 1 } → "2026-1C".
export function quarterIdOf(period: { anio: number; numero: number }): string {
  return `${period.anio}-${period.numero}C`;
}

// Fecha (AAAA-MM-DD) de hoy en Argentina.
export function argentinaToday(now: Date): string {
  return now.toLocaleDateString("en-CA", { timeZone: ARGENTINA_TZ });
}

// --- Cuatrimestres definidos por eventos (academic.term-defined.v1) ---

// Período tal como lo publica G9 en el bus (data del evento; puede traer más campos que los obligatorios).
export interface TermDefinition {
  termId: string;
  startDate: string;
  endDate: string | null;
  anio: number | null;
  numero: number | null;
  name: string | null;
}

// Un cuatrimestre del catálogo: de G9 /periodos, de eventos term-defined o de los dos.
export interface QuarterSpan {
  // "2026-1C".
  id: string;
  // AAAA-MM-DD.
  start: string;
  end: string | null;
  // Ids con los que las fuentes llaman al período (id numérico de G9, termId del evento); sirven para mapear `periodId`.
  periodIds: string[];
}

const DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;

// "2026-08-10T00:00:00Z" → "2026-08-10"; null si no empieza con una fecha.
export function datePart(value: unknown): string | null {
  return typeof value === "string" && DATE_PREFIX.test(value) ? value.slice(0, 10) : null;
}

// Id de cuatrimestre de un término: anio + numero si vienen; si no, un `AAAA-1C` en el nombre; si no, el mes de
// startDate (marzo a julio = 1C, agosto a diciembre = 2C; enero y febrero cuentan como 1C del mismo año).
export function quarterIdOfTerm(term: TermDefinition): string | null {
  if (term.anio !== null && (term.numero === 1 || term.numero === 2)) return `${term.anio}-${term.numero}C`;

  const named = term.name === null ? null : /(\d{4})\s*-?\s*([12])\s*C\b/i.exec(term.name);
  if (named) return `${named[1]}-${named[2]}C`;

  const start = datePart(term.startDate);
  if (start === null) return null;
  return `${start.slice(0, 4)}-${Number(start.slice(5, 7)) >= 8 ? 2 : 1}C`;
}

// Une los períodos de G9 con los de los eventos: un cuatrimestre por id, ordenado por inicio. Si los dos fuentes lo traen,
// valen las fechas de G9 y se juntan los ids.
export function mergeQuarterSpans(g9: { id: number | string; anio: number; numero: number; fechaInicio: string; fechaFin: string }[], terms: TermDefinition[]): QuarterSpan[] {
  const byId = new Map<string, QuarterSpan>();
  const add = (span: QuarterSpan, preferred: boolean) => {
    const existing = byId.get(span.id);
    if (!existing) return void byId.set(span.id, span);
    existing.periodIds = [...new Set([...existing.periodIds, ...span.periodIds])];
    if (preferred) {
      existing.start = span.start;
      existing.end = span.end;
    }
  };

  for (const period of g9) {
    add({ id: quarterIdOf(period), start: datePart(period.fechaInicio) ?? `${period.anio}-01-01`, end: datePart(period.fechaFin), periodIds: [String(period.id)] }, true);
  }
  for (const term of terms) {
    const id = quarterIdOfTerm(term);
    const start = datePart(term.startDate);
    if (id === null || start === null) continue;
    add({ id, start, end: datePart(term.endDate), periodIds: [term.termId] }, false);
  }

  return [...byId.values()].sort((a, b) => a.start.localeCompare(b.start));
}

// Rango de fechas con el que se asigna un resultado sin período: desde el inicio del cuatrimestre hasta el día anterior al
// inicio del siguiente (los resultados se publican después de terminar la cursada); el último no tiene tope.
export function quarterDateRanges(spans: QuarterSpan[]): { id: string; from: string; to: string | null }[] {
  return spans.map((span, index) => ({ id: span.id, from: span.start, to: spans[index + 1]?.start ?? null }));
}
