// Verifica backend/mocks/ (docs/INTEGRACION.md, 5.3): que cada archivo tenga el shape de la spec y que los ids
// referenciados existan (entre mocks y contra los eventos de demo de demo/dataset.ts). Sale con código 1 si algo falla.
//   npm run mocks:check
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { argentinaMonthStart, nextMonthYm } from "../src/domain/services/wallet-range.service";
import { buildDemoDataset } from "../demo/dataset";
import { UNKNOWN_LOCATION_ID } from "../demo/ids";
import { validateEnvelope } from "../src/domain/services/event-envelope-validator.service";

const MOCKS_DIR = path.resolve(__dirname, "..", process.env.MOCKS_DIR?.trim() || "mocks");
const errors: string[] = [];
let checked = 0;

const fail = (file: string, message: string) => errors.push(`${file}: ${message}`);

type Obj = Record<string, unknown>;
const isObj = (value: unknown): value is Obj => typeof value === "object" && value !== null && !Array.isArray(value);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONEY = /^\d+\.\d{2}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function read(relativePath: string): unknown {
  const file = path.join(MOCKS_DIR, relativePath);
  if (!existsSync(file)) {
    fail(relativePath, "no existe");
    return undefined;
  }
  checked += 1;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (isObj(parsed) && "__mockStatus" in parsed) {
      fail(relativePath, "es una falla simulada (__mockStatus): el demo no debería dejarla activa");
      return undefined;
    }
    return parsed;
  } catch (error) {
    fail(relativePath, `JSON inválido (${(error as Error).message})`);
    return undefined;
  }
}

function list(relativePath: string): string[] {
  const dir = path.join(MOCKS_DIR, path.dirname(relativePath));
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)) : [];
}

// Chequea que `item` tenga los campos con el tipo pedido; "?" al final = opcional.
function shape(file: string, where: string, item: unknown, spec: Record<string, string>): item is Obj {
  if (!isObj(item)) {
    fail(file, `${where} debe ser un objeto`);
    return false;
  }
  let ok = true;
  for (const [key, kind] of Object.entries(spec)) {
    const optional = kind.endsWith("?");
    const type = optional ? kind.slice(0, -1) : kind;
    const value = item[key];
    if (value === undefined || value === null) {
      if (!optional) {
        fail(file, `${where}.${key} es obligatorio`);
        ok = false;
      }
      continue;
    }
    const valid =
      type === "uuid" ? typeof value === "string" && UUID.test(value)
      : type === "money" ? typeof value === "string" && MONEY.test(value)
      : type === "date" ? typeof value === "string" && DATE.test(value)
      : type === "int" ? Number.isInteger(value)
      : type === "array" ? Array.isArray(value)
      : type === "object" ? isObj(value)
      : typeof value === type;
    if (!valid) {
      fail(file, `${where}.${key} debe ser ${type} (vino ${JSON.stringify(value)})`);
      ok = false;
    }
  }
  return ok;
}

function array(file: string, content: unknown): Obj[] {
  if (!Array.isArray(content)) {
    if (content !== undefined) fail(file, "debe ser una lista");
    return [];
  }
  return content.filter((item): item is Obj => isObj(item) || (fail(file, "todos los elementos deben ser objetos"), false));
}

// ---------------------------------------------------------------------------------------------
// backoffice
// ---------------------------------------------------------------------------------------------

const siteIds = new Set<string>();
{
  const file = "backoffice/sites.json";
  const content = read(file);
  if (content !== undefined) {
    if (!isObj(content) || !Array.isArray(content.items)) fail(file, 'debe ser { "items": [...], "nextCursor": null }');
    else {
      content.items.forEach((site, index) => {
        if (shape(file, `items[${index}]`, site, { siteId: "uuid", code: "string", name: "string", status: "string", timezone: "string?" })) {
          if (!["ACTIVE", "INACTIVE"].includes(String(site.status))) fail(file, `items[${index}].status inválido (${site.status})`);
          siteIds.add(String(site.siteId));
        }
      });
    }
  }
}

const userIds = new Set(list("backoffice/users/x.json"));
for (const id of userIds) {
  const file = `backoffice/users/${id}.json`;
  const user = read(file);
  if (shape(file, "ficha", user, { userId: "uuid", firstName: "string", lastName: "string", roles: "array", status: "string", siteId: "uuid?" })) {
    if (user.userId !== id) fail(file, `userId (${user.userId}) no coincide con el nombre del archivo`);
    if (user.siteId && !siteIds.has(String(user.siteId))) fail(file, `siteId ${user.siteId} no existe en backoffice/sites.json`);
  }
}

// Totales de sueldos: un archivo por mes con su item (GET /internal/v1/payroll/summary). Montos con dos decimales y las sumas que
// garantiza Backoffice: gross - deductions = net, paid + reversed + pending = net, conceptos y aperturas iguales al mes.
for (const month of list("backoffice/payroll-summary/x.json").filter((name) => /^\d{4}-\d{2}$/.test(name))) {
  const file = `backoffice/payroll-summary/${month}.json`;
  const item = read(file);
  const monthSpec = { period: "string", people: "int", salaries: "int", gross: "money", deductions: "money", net: "money", paid: "money", reversed: "money", pending: "money", concepts: "array", byJob: "array", byCategory: "array", bySite: "array" };
  if (!shape(file, "item", item, monthSpec)) continue;
  if (item.period !== month) fail(file, `period (${item.period}) no coincide con el nombre del archivo`);
  const cents = (value: unknown) => Math.round(Number(value) * 100);
  if (cents(item.gross) - cents(item.deductions) !== cents(item.net)) fail(file, "gross - deductions tiene que dar net");
  if (cents(item.paid) + cents(item.reversed) + cents(item.pending) !== cents(item.net)) fail(file, "paid + reversed + pending tiene que dar net");
  const concepts = array(file, item.concepts);
  concepts.forEach((concept, index) => {
    if (shape(file, `concepts[${index}]`, concept, { code: "string", name: "string", type: "string", amount: "money" }) && !["EARNING", "DEDUCTION"].includes(String(concept.type))) {
      fail(file, `concepts[${index}].type debe ser EARNING o DEDUCTION`);
    }
  });
  const conceptSum = (type: string) => concepts.filter((concept) => concept.type === type).reduce((total, concept) => total + cents(concept.amount), 0);
  if (concepts.length > 0 && (conceptSum("EARNING") !== cents(item.gross) || conceptSum("DEDUCTION") !== cents(item.deductions))) {
    fail(file, "los conceptos EARNING tienen que sumar gross y los DEDUCTION, deductions");
  }
  const openings: [key: string, spec: Record<string, string>][] = [
    ["byJob", { job: "string" }],
    ["byCategory", { category: "string", name: "string" }],
    ["bySite", { siteId: "uuid", name: "string" }],
  ];
  for (const [key, extra] of openings) {
    const rows = array(file, item[key]);
    rows.forEach((row, index) => {
      if (!shape(file, `${key}[${index}]`, row, { ...extra, salaries: "int", gross: "money", deductions: "money", net: "money" })) return;
      if (cents(row.gross) - cents(row.deductions) !== cents(row.net)) fail(file, `${key}[${index}]: gross - deductions tiene que dar net`);
      if (key === "bySite" && !siteIds.has(String(row.siteId))) fail(file, `${key}[${index}].siteId ${row.siteId} no existe en backoffice/sites.json`);
    });
    if (rows.length === 0) continue;
    for (const field of ["gross", "deductions", "net"]) {
      if (rows.reduce((total, row) => total + cents(row[field]), 0) !== cents(item[field])) fail(file, `${key}: la suma de ${field} no da la del mes`);
    }
    if (rows.reduce((total, row) => total + Number(row.salaries), 0) !== item.salaries) fail(file, `${key}: la suma de salaries no da la del mes`);
  }
}

// ---------------------------------------------------------------------------------------------
// core
// ---------------------------------------------------------------------------------------------

{
  const file = "core/users.json";
  array(file, read(file)).forEach((user, index) => {
    if (shape(file, `[${index}]`, user, { id: "uuid", email: "string", password: "string", roles: "array", permissions: "array", careerIds: "array", status: "string" })) {
      if (!String(user.email).endsWith("@uade.edu.ar")) fail(file, `[${index}].email debe ser @uade.edu.ar`);
    }
  });
}

for (const month of list("core/wallets-aggregates/x.json").filter((name) => /^\d{4}-\d{2}$/.test(name))) {
  const file = `core/wallets-aggregates/${month}.json`;
  const content = read(file);
  if (!shape(file, "body", content, { range: "object", currency: "string", outstandingBalance: "money", walletCount: "int", groups: "array" })) continue;
  const range = content.range as Obj;
  // Un archivo = un mes calendario argentino completo: range en ISO UTC, [inicio del mes, inicio del siguiente).
  const expectedFrom = new Date(argentinaMonthStart(month)).toISOString();
  const expectedTo = new Date(argentinaMonthStart(nextMonthYm(month))).toISOString();
  if (range.from !== expectedFrom || range.to !== expectedTo) fail(file, `range debe ser { from: "${expectedFrom}", to: "${expectedTo}" } (vino ${range.from} / ${range.to})`);
  (content.groups as unknown[]).forEach((group, index) => {
    if (shape(file, `groups[${index}]`, group, { key: "string", type: "string", count: "int", total: "money" })) {
      if ("month" in (group as Obj)) fail(file, `groups[${index}] no lleva "month": el mock lo agrega con groupBy=month`);
      if (!["CREDIT", "DEBIT", "REVERSAL"].includes(String(group.type))) fail(file, `groups[${index}].type inválido (${group.type})`);
      // originalConcept y reverses (I-33) sólo van en las reversas, y juntos.
      const reversal = group as Obj;
      if ("originalConcept" in reversal || "reverses" in reversal) {
        if (reversal.type !== "REVERSAL") fail(file, `groups[${index}]: originalConcept/reverses sólo van en grupos REVERSAL`);
        if (typeof reversal.originalConcept !== "string" || !["CREDIT", "DEBIT"].includes(String(reversal.reverses))) {
          fail(file, `groups[${index}]: originalConcept (texto) y reverses (CREDIT | DEBIT) van juntos`);
        }
      }
    }
  });
}

// Event log de CORE (backfill): filas con datos de CORE y el envelope original en `payload`. Opcional.
{
  const file = "core/events.json";
  if (existsSync(path.join(MOCKS_DIR, file))) {
    const seen = new Set<string>();
    array(file, read(file)).forEach((row, index) => {
      if (!shape(file, `[${index}]`, row, { eventId: "uuid", eventType: "string", source: "string", status: "string", createdAt: "string" })) return;
      if (seen.has(String(row.eventId))) fail(file, `[${index}].eventId repetido`);
      seen.add(String(row.eventId));
      if (Number.isNaN(Date.parse(String(row.createdAt)))) fail(file, `[${index}].createdAt no es una fecha ISO-8601`);
    });
  }
}

// ---------------------------------------------------------------------------------------------
// academic
// ---------------------------------------------------------------------------------------------

const periodIds = new Set<number>();
const periodById = new Map<number, Obj>();
array("academic/periodos.json", read("academic/periodos.json")).forEach((period, index) => {
  const file = "academic/periodos.json";
  if (shape(file, `[${index}]`, period, { id: "int", anio: "int", numero: "int", fechaInicio: "date", fechaFin: "date", inscripcionDesde: "date", inscripcionHasta: "date" })) {
    periodIds.add(Number(period.id));
    periodById.set(Number(period.id), period);
  }
});

const academicSites = new Map<number, string>();
array("academic/sedes.json", read("academic/sedes.json")).forEach((site, index) => {
  const file = "academic/sedes.json";
  if (shape(file, `[${index}]`, site, { id: "int", backofficeSiteId: "uuid", nombre: "string", direccion: "string", estado: "string" })) {
    academicSites.set(Number(site.id), String(site.backofficeSiteId));
    if (!siteIds.has(String(site.backofficeSiteId))) fail(file, `[${index}].backofficeSiteId ${site.backofficeSiteId} no existe en backoffice/sites.json`);
  }
});

const careerIds = new Set<number>();
array("academic/carreras.json", read("academic/carreras.json")).forEach((career, index) => {
  if (shape("academic/carreras.json", `[${index}]`, career, { id: "int", codigo: "string", nombre: "string", facultad: "string" })) careerIds.add(Number(career.id));
});

const planIds = new Set<number>();
for (const id of list("academic/planes/x.json")) {
  const file = `academic/planes/${id}.json`;
  if (!careerIds.has(Number(id))) fail(file, `la carrera ${id} no existe en carreras.json`);
  array(file, read(file)).forEach((plan, index) => {
    if (shape(file, `[${index}]`, plan, { id: "int", codigo: "string", nombre: "string", estado: "string", carreraId: "int" })) {
      planIds.add(Number(plan.id));
      if (String(plan.carreraId) !== id) fail(file, `[${index}].carreraId (${plan.carreraId}) no coincide con el archivo`);
      if (!["ACTIVO", "PLANIFICADO"].includes(String(plan.estado))) fail(file, `[${index}].estado inválido (${plan.estado})`);
    }
  });
}

const subjectById = new Map<number, Obj>();
for (const id of list("academic/asignaturas/x.json")) {
  const file = `academic/asignaturas/${id}.json`;
  if (!planIds.has(Number(id))) fail(file, `el plan ${id} no existe en ningún planes/<carreraId>.json`);
  array(file, read(file)).forEach((subject, index) => {
    if (shape(file, `[${index}]`, subject, { id: "int", codigo: "string", nombre: "string", planId: "int" })) {
      if (String(subject.planId) !== id) fail(file, `[${index}].planId (${subject.planId}) no coincide con el archivo`);
      subjectById.set(Number(subject.id), subject);
    }
  });
}

interface CourseRef {
  id: number;
  periodId: number;
  asignaturaId: number;
  sedeId: number;
}
const courseById = new Map<number, CourseRef>();
const COURSE_STATES = ["PLANIFICADO", "EN_CURSO", "FINALIZADO", "CANCELADO"];
const teacherRefs: [file: string, id: string][] = [];

for (const id of list("academic/cursos/x.json")) {
  const file = `academic/cursos/${id}.json`;
  if (!periodIds.has(Number(id))) fail(file, `el período ${id} no existe en periodos.json`);
  array(file, read(file)).forEach((course, index) => {
    const where = `[${index}]`;
    if (!shape(file, where, course, { id: "int", codigo: "string", asignaturaId: "int", periodoId: "int", sedeId: "int", estado: "string", modalidad: "string", fechaInicio: "date", fechaFin: "date", inscriptosActivos: "int", cupoMaximo: "int?", docentes: "array?" })) return;
    courseById.set(Number(course.id), { id: Number(course.id), periodId: Number(course.periodoId), asignaturaId: Number(course.asignaturaId), sedeId: Number(course.sedeId) });
    if (String(course.periodoId) !== id) fail(file, `${where}.periodoId (${course.periodoId}) no coincide con el archivo`);
    if (!subjectById.has(Number(course.asignaturaId))) fail(file, `${where}.asignaturaId ${course.asignaturaId} no existe en academic/asignaturas`);
    if (!academicSites.has(Number(course.sedeId))) fail(file, `${where}.sedeId ${course.sedeId} no existe en academic/sedes.json`);
    if (!COURSE_STATES.includes(String(course.estado))) fail(file, `${where}.estado inválido (${course.estado})`);
    for (const docente of (course.docentes as Obj[] | undefined) ?? []) {
      if (shape(file, `${where}.docentes[]`, docente, { docenteId: "uuid", rol: "string" })) teacherRefs.push([file, String(docente.docenteId)]);
    }
  });
}

for (const id of list("academic/curso-detalle/x.json")) {
  const file = `academic/curso-detalle/${id}.json`;
  const detail = read(file);
  // Shape real de G9: { curso, docentes: [{ id, docenteId, rol }], inscripciones: [{ id, alumnoId, estado, notaFinal, fechaResultado }] }.
  if (!shape(file, "body", detail, { curso: "object", docentes: "array", inscripciones: "array" })) continue;
  (detail.inscripciones as Obj[]).forEach((inscripcion, index) => {
    shape(file, `inscripciones[${index}]`, inscripcion, { id: "int", alumnoId: "uuid", estado: "string" });
  });
  const curso = detail.curso as Obj;
  if (shape(file, "curso", curso, { id: "int", codigo: "string", asignatura: "object", periodo: "object", sedeId: "int", estado: "string", inscriptosActivos: "int" })) {
    if (String(curso.id) !== id) fail(file, `curso.id (${curso.id}) no coincide con el archivo`);
    const listed = courseById.get(Number(curso.id));
    if (!listed) fail(file, `el curso ${id} no figura en ningún academic/cursos/<periodoId>.json`);
    else {
      if (Number((curso.periodo as Obj).id) !== listed.periodId) fail(file, "curso.periodo.id no coincide con el listado de cursos");
      if (Number((curso.asignatura as Obj).id) !== listed.asignaturaId) fail(file, "curso.asignatura.id no coincide con el listado de cursos");
      if (Number(curso.sedeId) !== listed.sedeId) fail(file, "curso.sedeId no coincide con el listado de cursos");
    }
  }
  for (const docente of detail.docentes as Obj[]) {
    if (shape(file, "docentes[]", docente, { id: "int", docenteId: "uuid", rol: "string" })) {
      teacherRefs.push([file, String(docente.docenteId)]);
      if (!["TITULAR", "ADJUNTO", "AUXILIAR"].includes(String(docente.rol))) fail(file, `docentes[].rol inválido (${docente.rol})`);
    }
  }
}

for (const [file, teacherId] of teacherRefs) {
  if (!userIds.has(teacherId)) fail(file, `el docente ${teacherId} no tiene ficha en backoffice/users/`);
}

// Resultados de cursada (GET /internal/v1/resultados-cursada): { items, nextCursor }, un archivo por período.
const RESULT_STATUSES = ["APROBADO", "DESAPROBADO", "LIBRE", "BAJA", "REGULAR", "INSCRIPTO", "CURSANDO"];
const FINAL_RESULT_STATUSES = ["APROBADO", "DESAPROBADO", "LIBRE"];
for (const id of list("academic/resultados-cursada/x.json")) {
  const file = `academic/resultados-cursada/${id}.json`;
  const body = read(file);
  if (!shape(file, "body", body, { items: "array" })) continue;
  if (!periodIds.has(Number(id))) fail(file, `el período ${id} no existe en academic/periodos.json`);
  (body.items as unknown[]).forEach((item, index) => {
    const where = `items[${index}]`;
    // Obligatorios de G9: courseId, subjectId, termId, studentId, enrollmentId, status, passed, resultDate (puede ser null),
    // finalGrade (siempre presente; número o null) y teachers. Ids como texto.
    if (!shape(file, where, item, { studentId: "uuid", courseId: "string", subjectId: "string", termId: "string", enrollmentId: "string", status: "string", teachers: "array" })) return;
    if (typeof item.passed !== "boolean") fail(file, `${where}.passed debe ser true o false`);
    if (!("finalGrade" in item)) fail(file, `${where}.finalGrade es obligatorio (número o null)`);
    if (!("resultDate" in item)) fail(file, `${where}.resultDate es obligatorio (fecha o null)`);
    else if (item.resultDate === null ? FINAL_RESULT_STATUSES.includes(String(item.status)) : typeof item.resultDate !== "string" || !DATE.test(item.resultDate)) {
      fail(file, `${where}.resultDate debe ser AAAA-MM-DD (null sólo en estados no finales)`);
    }
    if (item.termId !== id) fail(file, `${where}.termId (${item.termId}) no coincide con el archivo`);
    if (item.periodId !== undefined && item.periodId !== id) fail(file, `${where}.periodId (${item.periodId}) no coincide con el archivo`);
    if (!RESULT_STATUSES.includes(String(item.status))) fail(file, `${where}.status inválido (${item.status})`);
    if (item.finalGrade !== null && item.finalGrade !== undefined && (typeof item.finalGrade !== "number" || item.finalGrade < 0 || item.finalGrade > 10)) {
      fail(file, `${where}.finalGrade debe ser null o un número de 0 a 10`);
    }
    if (item.siteId !== null && item.siteId !== undefined && !siteIds.has(String(item.siteId))) fail(file, `${where}.siteId no existe en backoffice/sites.json`);
    if (!courseById.has(Number(item.courseId))) fail(file, `${where}.courseId ${item.courseId} no existe en academic/cursos`);
    for (const teacher of (item.teachers as Obj[] | undefined) ?? []) {
      if (!userIds.has(String(teacher.teacherId))) fail(file, `${where}.teachers: el docente ${teacher.teacherId} no tiene ficha en backoffice/users/`);
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Eventos de demo contra los mocks
// ---------------------------------------------------------------------------------------------

const { events } = buildDemoDataset();
const upsertedLocations = new Set(events.filter((event) => event.eventType === "backoffice.location.upserted.v1").map((event) => String(event.data.locationId)));
const eventProblems = new Map<string, number>();
const note = (message: string) => eventProblems.set(message, (eventProblems.get(message) ?? 0) + 1);
const checkedKeys = new Set<string>();

for (const event of events) {
  const validation = validateEnvelope(event);
  if ("problems" in validation) note(`${event.eventType}: no pasa la validación del contrato (${validation.problems[0]})`);

  const data = event.data;
  const siteId = typeof data.siteId === "string" ? data.siteId : null;
  if (siteId && !siteIds.has(siteId)) note(`${event.eventType}: siteId ${siteId} no existe en backoffice/sites.json`);

  if (event.eventType === "academic.course-result.published.v1") {
    const course = courseById.get(Number(data.courseId));
    const key = `${data.courseId}`;
    if (checkedKeys.has(key)) continue;
    checkedKeys.add(key);
    if (!course) note(`course-result: courseId ${data.courseId} no existe en academic/cursos`);
    else {
      if (String(course.periodId) !== data.periodId) note(`course-result: periodId ${data.periodId} no es el del curso ${data.courseId} (${course.periodId})`);
      if (String(course.asignaturaId) !== data.subjectId) note(`course-result: subjectId ${data.subjectId} no es el del curso ${data.courseId} (${course.asignaturaId})`);
      if (academicSites.get(course.sedeId) !== siteId) note(`course-result: siteId del curso ${data.courseId} no coincide con la sede del curso en academic/sedes.json`);
    }
    if (!periodIds.has(Number(data.periodId))) note(`course-result: periodId ${data.periodId} no existe en academic/periodos.json`);
    const subject = subjectById.get(Number(data.subjectId));
    if (!subject) note(`course-result: subjectId ${data.subjectId} no existe en academic/asignaturas`);
    else if (data.subjectCode !== subject.codigo) note(`course-result: subjectCode ${data.subjectCode} no es el código de la asignatura ${data.subjectId} (${subject.codigo})`);
    for (const teacher of (data.teachers as Obj[] | undefined) ?? []) {
      if (!userIds.has(String(teacher.teacherId))) note(`course-result: el docente ${teacher.teacherId} no tiene ficha en backoffice/users/`);
    }
  }

  // La locación sin location.upserted es el caso borde "evento sin sede" y es la única permitida.
  if (event.eventType === "events.event.created.v1" && data.locationId !== UNKNOWN_LOCATION_ID && !upsertedLocations.has(String(data.locationId))) {
    note(`events.event.created: locationId ${data.locationId} no tiene backoffice.location.upserted.v1`);
  }
}
for (const [message, count] of eventProblems) errors.push(`eventos de demo: ${message}${count > 1 ? ` (${count} veces)` : ""}`);

// ---------------------------------------------------------------------------------------------

if (errors.length > 0) {
  console.error(`mocks:check falló (${errors.length} problemas en ${checked} archivos):`);
  for (const message of errors.slice(0, 60)) console.error(`  - ${message}`);
  if (errors.length > 60) console.error(`  ... y ${errors.length - 60} más`);
  process.exit(1);
}
console.log(`mocks:check OK: ${checked} archivos con el shape de la spec y ${events.length} eventos de demo con ids que existen en los mocks.`);
