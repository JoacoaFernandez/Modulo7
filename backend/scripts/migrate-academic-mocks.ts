// Migra mocks/academic/** al shape real de G9 (probado contra su API, Trello 03/12) SIN perder datos ni pisar ediciones a mano:
// sólo agrega los campos que faltan y deja intacto lo que ya existe. Es idempotente (volver a correrlo no cambia nada).
//   npm run mocks:migrate-academic            # escribe
//   npm run mocks:migrate-academic -- --dry-run
// Agrega: periodos (inscripcionDesde/Hasta), sedes (direccion, estado), cursos (modalidad, fechaInicio/Fin), curso-detalle
// (campos de `curso`, `docentes[].id`, `inscripciones`) y resultados-cursada (termId, courseCode, academicSiteId, siteName,
// enrollmentId, passed, resultDate null si falta). Los valores salen de lo que ya hay en los mocks y de demo/.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { enrollmentIdOf } from "../demo/dataset";
import { SITES } from "../demo/ids";

type Obj = Record<string, unknown>;
const MOCKS = path.resolve(__dirname, "..", "mocks", "academic");
const dryRun = process.argv.includes("--dry-run");
let changed = 0;

const read = (file: string): unknown => JSON.parse(readFileSync(path.join(MOCKS, file), "utf8"));
const jsonFiles = (dir: string): string[] => (existsSync(path.join(MOCKS, dir)) ? readdirSync(path.join(MOCKS, dir)).filter((name) => name.endsWith(".json")) : []);
const shiftDate = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

// Completa sólo lo que falta (undefined); nunca pisa un valor existente.
function fill(target: Obj, extra: Obj): boolean {
  let touched = false;
  for (const [key, value] of Object.entries(extra)) {
    if (target[key] === undefined && value !== undefined) {
      target[key] = value;
      touched = true;
    }
  }
  return touched;
}

function save(file: string, content: unknown, touched: boolean, compact = false): void {
  if (!touched) return;
  changed++;
  console.log(`${dryRun ? "[dry-run] " : ""}migrado ${file}`);
  if (dryRun) return;
  // Los resultados van uno por línea (pesan cientos de KB), igual que los genera mocks:generate.
  const text = compact
    ? `{\n  "items": [\n${(content as { items: unknown[] }).items.map((item) => `    ${JSON.stringify(item)}`).join(",\n")}\n  ],\n  "nextCursor": ${JSON.stringify((content as { nextCursor?: unknown }).nextCursor ?? null)}\n}\n`
    : `${JSON.stringify(content, null, 2)}\n`;
  writeFileSync(path.join(MOCKS, file), text);
}

// --- periodos y sedes
const periods = read("periodos.json") as Obj[];
save("periodos.json", periods, periods.map((p) => fill(p, { inscripcionDesde: shiftDate(String(p.fechaInicio), -35), inscripcionHasta: shiftDate(String(p.fechaInicio), -3) })).some(Boolean));
const periodById = new Map(periods.map((p) => [String(p.id), p]));

const sites = read("sedes.json") as Obj[];
save("sedes.json", sites, sites.map((s) => {
  const site = SITES.find((candidate) => candidate.id === s.backofficeSiteId);
  return fill(s, { direccion: site?.address, estado: site?.status });
}).some(Boolean));

// --- cursos (listado) y su índice
const courseById = new Map<string, Obj>();
for (const name of jsonFiles("cursos")) {
  const file = `cursos/${name}`;
  const courses = read(file) as Obj[];
  const period = periodById.get(name.replace(".json", ""));
  const touched = courses.map((course) => {
    courseById.set(String(course.id), course);
    return fill(course, { modalidad: "PRESENCIAL", fechaInicio: period?.fechaInicio, fechaFin: period?.fechaFin });
  }).some(Boolean);
  save(file, courses, touched);
}

// --- detalle de curso: { curso, docentes, inscripciones }
for (const name of jsonFiles("curso-detalle")) {
  const file = `curso-detalle/${name}`;
  const detail = read(file) as { curso: Obj; docentes: Obj[]; inscripciones?: unknown[] };
  const listed = courseById.get(String(detail.curso.id));
  const periodId = String((detail.curso.periodo as Obj | undefined)?.id ?? listed?.periodoId);
  const period = periodById.get(periodId);
  let touched = fill(detail.curso, {
    codigo: listed?.codigo, modalidad: listed?.modalidad ?? "PRESENCIAL", cupoMaximo: listed?.cupoMaximo, inscriptosActivos: listed?.inscriptosActivos,
    sedeNombre: listed?.sedeNombre, fechaInicio: period?.fechaInicio, fechaFin: period?.fechaFin,
  });
  if (detail.curso.periodo && period) touched = fill(detail.curso.periodo as Obj, { fechaInicio: period.fechaInicio, fechaFin: period.fechaFin, inscripcionDesde: period.inscripcionDesde, inscripcionHasta: period.inscripcionHasta }) || touched;
  detail.docentes.forEach((docente, index) => {
    touched = fill(docente, { id: Number(detail.curso.id) * 10 + index + 1 }) || touched;
  });
  if (detail.inscripciones === undefined) {
    detail.inscripciones = [];
    touched = true;
  }
  save(file, detail, touched);
}

// --- resultados de cursada: { items, nextCursor }
for (const name of jsonFiles("resultados-cursada")) {
  const file = `resultados-cursada/${name}`;
  const body = read(file) as { items: Obj[]; nextCursor?: string | null };
  const touched = body.items.map((item) => {
    const course = courseById.get(String(item.courseId));
    return fill(item, {
      termId: item.periodId,
      courseCode: course?.codigo,
      academicSiteId: course?.sedeId === undefined ? undefined : String(course.sedeId),
      siteName: course?.sedeNombre,
      enrollmentId: enrollmentIdOf(String(item.courseId), String(item.studentId)),
      passed: item.status === "APROBADO",
      resultDate: null,
    });
  }).some(Boolean);
  save(file, body, touched, true);
}

console.log(changed === 0 ? "Los mocks de academic ya tienen el shape real." : `${changed} archivo(s) ${dryRun ? "a migrar" : "migrados"}.`);
