// Backoffice (G8): sedes, nombre de usuario y totales de sueldos.
export type SiteStatus = "ACTIVE" | "INACTIVE";

export interface BackofficeSite {
  siteId: string;
  code: string;
  name: string;
  status: SiteStatus;
}

// Totales de sueldos de un mes (GET /internal/v1/payroll/summary, 09/12), sin personas. Los montos vienen como texto con dos
// decimales. Siempre: gross - deductions = net, paid + reversed + pending = net, y cada apertura suma lo mismo que el mes.
// `net` es lo mismo que el concepto PAYROLL de CORE: no se suman las dos fuentes.
export interface PayrollOpening {
  salaries: number;
  gross: string;
  deductions: string;
  net: string;
}

export interface PayrollMonth {
  // AAAA-MM
  period: string;
  people: number;
  // Quien tiene dos cargos cobra dos sueldos.
  salaries: number;
  gross: string;
  deductions: string;
  net: string;
  paid: string;
  reversed: string;
  pending: string;
  concepts: { code: string; name: string; type: "EARNING" | "DEDUCTION"; amount: string }[];
  // TEACHER (docentes) y ADMIN (administrativos).
  byJob: (PayrollOpening & { job: string })[];
  byCategory: (PayrollOpening & { category: string; name: string })[];
  // Sede actual de cada persona.
  bySite: (PayrollOpening & { siteId: string; name: string })[];
}

export interface PayrollSummary {
  currency: string;
  from: string;
  to: string;
  generatedAt: string;
  // Un item por mes del rango, del más viejo al más nuevo; un mes sin liquidaciones viene en cero.
  items: PayrollMonth[];
}

export interface BackofficeGateway {
  // Todas las sedes (el gateway sigue el cursor); el filtro de sede usa las ACTIVE.
  listSites(): Promise<BackofficeSite[]>;
  // "Nombre Apellido"; null si el usuario no existe (404). Otros errores suben como GatewayError.
  getUserDisplayName(userId: string): Promise<string | null>;
  // Olvida el nombre cacheado (lo llaman los eventos backoffice.user.*).
  invalidateUser(userId: string): void;
  // Totales de sueldos de los meses [fromYm, toYm] (AAAA-MM, incluidos; hasta 24).
  getPayrollSummary(fromYm: string, toYm: string): Promise<PayrollSummary>;
}
