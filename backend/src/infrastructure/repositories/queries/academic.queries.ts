// Queries del tablero académico sobre inbox_events: resultados finales de curso (academic.course-result.published.v1 y
// teacher.course-result.published.v1, que se normalizan al mismo shape) y períodos definidos (academic.term-defined.v1).
// Todo lo demás del tablero (cursos, asignaturas sin datos en el evento, nombres) viene de los gateways (docs/INTEGRACION.md, 6.1).
import { Prisma, PrismaClient } from "@prisma/client";
import { COURSE_RESULT_APPROVED_STATUSES, COURSE_RESULT_COUNTED_STATUSES } from "../../config/dashboard.config";
import { datePart, QuarterSpan, quarterDateRanges, TermDefinition } from "../../../domain/services/period-catalog.service";
import { siteFilter } from "./query-helpers";

// Resultados vigentes agrupados por cuatrimestre, curso, materia y docentes; la facultad y el nombre del docente se resuelven en Node.
export interface CourseResultRow {
  // Cuatrimestre ("2026-2C") al que se asignó el resultado.
  quarter: string;
  subjectId: string;
  // Del evento; null si no los mandó (se completan con el catálogo).
  subjectCode: string | null;
  subjectName: string | null;
  courseId: string;
  // Docentes del evento (todos los roles); null si el evento no trae docente (se usan los de G9).
  teacherIds: string[] | null;
  total: number;
  approved: number;
}

// Ids de cada cuatrimestre del catálogo (id de G9, termId, el propio `AAAA-1C`), para mapear `periodId`.
function periodIdRows(spans: QuarterSpan[]): Prisma.Sql {
  const rows = spans.flatMap((span) => [...new Set([span.id, ...span.periodIds])].map((periodId) => Prisma.sql`(${periodId}::text, ${span.id}::text)`));
  return Prisma.join(rows);
}

// Estado vigente de cada (alumno, curso): el último según occurred_at (una corrección se republica con eventId nuevo), sea cual
// sea el tipo de evento. El estado se filtra DESPUÉS de elegir el último: si el último es REGULAR o BAJA, el alumno sale del
// cálculo. Cuatrimestre: `periodId` si se puede mapear; si no, por la fecha del resultado dentro de los rangos de `spans`.
// Con siteId (UUID de Backoffice) sólo cuentan los de esa sede; un resultado sin sede (null) cuenta sólo sin filtro de sede.
export async function queryCourseResults(prisma: PrismaClient, quarters: string[], spans: QuarterSpan[], siteId: string | null): Promise<CourseResultRow[]> {
  if (quarters.length === 0 || spans.length === 0) return [];

  const ranges = quarterDateRanges(spans).map((range) => Prisma.sql`(${range.from}::text, ${range.to}::text, ${range.id}::text)`);

  const rows = await prisma.$queryRaw<
    { quarter: string; subject_id: string; subject_code: string | null; subject_name: string | null; course_id: string; teachers: unknown; total: number; approved: number }[]
  >`
    WITH normalized AS (
      SELECT data->>'studentRef' AS student_ref, data->>'courseId' AS course_id, data->>'subjectId' AS subject_id,
        data->>'subjectCode' AS subject_code, data->>'subjectName' AS subject_name,
        NULLIF(data->>'periodId', '') AS period_id, data->>'siteId' AS site_id,
        CASE
          WHEN jsonb_typeof(data->'teachers') = 'array' THEN data->'teachers'
          WHEN NULLIF(data->>'teacherId', '') IS NOT NULL THEN jsonb_build_array(jsonb_build_object('teacherId', data->>'teacherId'))
        END AS teachers,
        UPPER(COALESCE(data->>'status', data->>'result')) AS status,
        LEFT(COALESCE(data->>'resultDate', data->>'publishedAt', to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')), 10) AS result_date,
        occurred_at, received_at
      FROM inbox_events
      WHERE event_type IN ('academic.course-result.published.v1', 'teacher.course-result.published.v1')
        AND data->>'studentRef' IS NOT NULL AND data->>'courseId' IS NOT NULL
    ),
    last_result AS (
      SELECT DISTINCT ON (student_ref, course_id) *
      FROM normalized
      ORDER BY student_ref, course_id, occurred_at DESC, received_at DESC
    ),
    placed AS (
      SELECT last_result.*,
        COALESCE(
          (SELECT m.quarter_id FROM (VALUES ${periodIdRows(spans)}) AS m(period_id, quarter_id) WHERE m.period_id = last_result.period_id LIMIT 1),
          (SELECT r.quarter_id FROM (VALUES ${Prisma.join(ranges)}) AS r(from_date, to_date, quarter_id)
            WHERE r.from_date <= last_result.result_date AND (r.to_date IS NULL OR last_result.result_date < r.to_date) LIMIT 1)
        ) AS quarter
      FROM last_result
    )
    SELECT quarter, subject_id, subject_code, subject_name, course_id, teachers,
           COUNT(*)::int AS total,
           (COUNT(*) FILTER (WHERE status IN (${Prisma.join(COURSE_RESULT_APPROVED_STATUSES)})))::int AS approved
    FROM placed
    WHERE quarter IN (${Prisma.join(quarters)})
      AND status IN (${Prisma.join(COURSE_RESULT_COUNTED_STATUSES)})
      ${siteFilter(siteId, Prisma.sql`site_id`)}
    GROUP BY quarter, subject_id, subject_code, subject_name, course_id, teachers`;

  return rows.map((row) => ({
    quarter: row.quarter,
    subjectId: row.subject_id,
    subjectCode: row.subject_code,
    subjectName: row.subject_name,
    courseId: row.course_id,
    teacherIds: parseTeacherIds(row.teachers),
    total: row.total,
    approved: row.approved,
  }));
}

// Períodos definidos por G9 en el bus: el último evento de cada termId. Un evento sin fecha de inicio válida se descarta.
export async function queryTermDefinitions(prisma: PrismaClient): Promise<TermDefinition[]> {
  const rows = await prisma.$queryRaw<{ data: Record<string, unknown> }[]>`
    SELECT DISTINCT ON (data->>'termId') data
    FROM inbox_events
    WHERE event_type = 'academic.term-defined.v1' AND data->>'termId' IS NOT NULL
    ORDER BY data->>'termId', occurred_at DESC, received_at DESC`;

  const toInt = (value: unknown): number | null => {
    const n = typeof value === "string" ? Number(value) : value;
    return typeof n === "number" && Number.isInteger(n) ? n : null;
  };

  return rows.flatMap(({ data }) => {
    const startDate = datePart(data.startDate);
    if (startDate === null) return [];
    return [{
      termId: String(data.termId),
      startDate,
      endDate: datePart(data.endDate),
      anio: toInt(data.anio),
      numero: toInt(data.numero),
      name: typeof data.name === "string" ? data.name : null,
    }];
  });
}

// Ids distintos de `teachers[].teacherId`; null si el evento no trae la lista (o viene vacía).
function parseTeacherIds(teachers: unknown): string[] | null {
  if (!Array.isArray(teachers)) return null;
  const ids = teachers.flatMap((teacher) => (typeof (teacher as { teacherId?: unknown })?.teacherId === "string" ? [(teacher as { teacherId: string }).teacherId] : []));
  // Una lista vacía equivale a no traer la lista: se completa con los docentes de G9.
  return ids.length > 0 ? [...new Set(ids)] : null;
}
