// Rutas de la API de Gestión Académica (G9), en un solo lugar para cambiarlas sin tocar el gateway.
// Todas las rutas están confirmadas por G9 y probadas contra su API real con el token de servicio (03/12/2026).
// Los ids son numéricos; los listados son arrays y el único paginado es resultados-cursada ({ items, nextCursor }).
export const ACADEMIC_ROUTES = {
  periods: () => "/internal/v1/periodos",
  sites: () => "/internal/v1/sedes",
  careers: () => "/internal/v1/carreras",
  plans: (careerId: number | string) => `/internal/v1/carreras/${encodeURIComponent(String(careerId))}/planes`,
  subjects: (planId: number | string) => `/internal/v1/planes/${encodeURIComponent(String(planId))}/asignaturas`,
  courses: () => "/internal/v1/cursos",
  // Histórico de resultados de cursada: ?periodId=&courseId=&cursor=&limit= (limit 1–500; también acepta periodoId/cursoId) → { items, nextCursor }.
  courseResults: () => "/internal/v1/resultados-cursada",
  course: (courseId: number | string) => `/internal/v1/cursos/${encodeURIComponent(String(courseId))}`,
} as const;
