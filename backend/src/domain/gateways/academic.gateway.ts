// Gestión Académica (G9): catálogo y cursos. Los ids de catálogo son numéricos en su API (en los resultados de cursada
// y eventos viajan como texto). Rutas confirmadas y probadas contra G9 real (docs/INTEGRACION.md, 4.3): ver
// infrastructure/integrations/academic/academic.routes.ts. Los campos que no usamos van como opcionales.
export interface AcademicPeriod {
  id: number;
  anio: number;
  numero: number;
  fechaInicio: string;
  fechaFin: string;
  inscripcionDesde?: string;
  inscripcionHasta?: string;
}

export interface AcademicSite {
  id: number;
  backofficeSiteId: string;
  nombre: string;
  direccion?: string;
  estado?: string;
}

export interface AcademicCareer {
  id: number;
  codigo: string;
  nombre: string;
  facultad: string;
  // G9 lo manda como texto («1,5 años»); el mock del demo, como número.
  duracion?: number | string;
  titulo?: string;
  estado?: string;
  ultimoPlanActivo?: AcademicPlan | null;
}

export interface AcademicPlan {
  id: number;
  codigo: string;
  nombre: string;
  vigenciaDesde?: string;
  cantidadAsignaturas?: number;
  estado: string;
  carreraId: number;
}

export interface AcademicSubject {
  id: number;
  codigo: string;
  nombre: string;
  anio?: number;
  creditos?: number;
  cargaHoraria?: number;
  estado?: string;
  planId: number;
}

export type CourseStatus = "PLANIFICADO" | "EN_CURSO" | "FINALIZADO" | "CANCELADO";

export interface AcademicCourse {
  id: number;
  codigo: string;
  asignaturaId: number;
  periodoId: number;
  sedeId: number;
  sedeNombre?: string;
  modalidad?: string;
  estado: CourseStatus;
  cupoMaximo?: number;
  fechaInicio?: string;
  fechaFin?: string;
  inscriptosActivos: number;
  // El listado real de G9 no trae docentes (salen del detalle); el mock puede traerlos.
  docentes?: { docenteId: string; rol: string }[];
}

// GET /cursos/{id} de G9: { curso, docentes, inscripciones }. `docentes[].id` es el id de la asignación.
export interface AcademicCourseDetail {
  curso: {
    id: number;
    codigo?: string;
    asignatura: { id: number; codigo: string; nombre: string };
    periodo: { id: number; anio: number; numero: number; fechaInicio?: string; fechaFin?: string };
    sedeId: number;
    sedeNombre?: string;
    modalidad?: string;
    estado: CourseStatus;
    cupoMaximo?: number;
    inscriptosActivos?: number;
  };
  docentes: { id?: number; docenteId: string; rol: string }[];
  inscripciones?: {
    id: number;
    alumnoId: string;
    fechaInscripcion?: string;
    estado: string;
    notaFinal: number | null;
    fechaResultado: string | null;
  }[];
}

// Estados de un resultado de cursada de G9. Finales: APROBADO, DESAPROBADO, LIBRE; el resto no es final (REGULAR,
// BAJA, INSCRIPTO, CURSANDO): no cuenta en la tasa y anula un resultado anterior.
export type CourseResultStatus = "APROBADO" | "DESAPROBADO" | "LIBRE" | "BAJA" | "REGULAR" | "INSCRIPTO" | "CURSANDO";

// Resultado de cursada: mismo formato que el `data` de academic.course-result.published.v1 (G9 real, 03/12). Ids como
// texto (se tolera número). `finalGrade` siempre está (número o null) y `resultDate` es null si el estado no es final.
export interface AcademicCourseResult {
  courseId: string | number;
  subjectId: string | number;
  termId: string | number;
  studentId: string;
  enrollmentId: string | number;
  status: CourseResultStatus;
  passed: boolean;
  resultDate: string | null;
  finalGrade: number | null;
  teachers: { teacherId: string; role: string }[];
  periodId?: string | number;
  careerId?: string | number;
  planId?: string | number;
  // UUID de Backoffice; null si el curso no tiene sede.
  siteId?: string | null;
  academicSiteId?: string | number;
  siteName?: string;
  courseCode?: string;
  subjectCode?: string;
  subjectName?: string;
}

export interface AcademicCourseResultsPage {
  items: AcademicCourseResult[];
  nextCursor: string | null;
}

// Errores como GatewayError con el `code` de G9 (RESOURCE_NOT_FOUND...).
export interface AcademicGateway {
  listPeriods(): Promise<AcademicPeriod[]>;
  listSites(): Promise<AcademicSite[]>;
  listCareers(): Promise<AcademicCareer[]>;
  listPlans(careerId: number | string): Promise<AcademicPlan[]>;
  listSubjects(planId: number | string): Promise<AcademicSubject[]>;
  listCourses(periodId: number | string): Promise<AcademicCourse[]>;
  getCourse(courseId: number | string): Promise<AcademicCourseDetail>;
  // Histórico de resultados de un período, paginado (GET /internal/v1/resultados-cursada); sin cursor = primera página.
  listCourseResults(periodId: number | string, cursor?: string, limit?: number): Promise<AcademicCourseResultsPage>;
}
