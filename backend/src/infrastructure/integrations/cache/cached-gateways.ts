// Decoradores con caché TTL para las implementaciones HTTP (docs/INTEGRACION.md, sección 2). Los mocks nunca se envuelven.
import { AcademicGateway, AcademicCourse, AcademicPeriod } from "../../../domain/gateways/academic.gateway";
import { BackofficeGateway } from "../../../domain/gateways/backoffice.gateway";
import { CoreWalletGateway, WalletAggregates, WalletAggregatesQuery } from "../../../domain/gateways/core-wallet.gateway";
import { currentMonthYm } from "../../../domain/services/period-catalog.service";
import { argentinaMonthStart } from "../../../domain/services/wallet-range.service";
import { TtlCache } from "./ttl-cache";

export interface CacheTtls {
  static: number;
  users: number;
  courses: number;
  aggregates: number;
}

const CLOSED_MONTH_TTL_SECONDS = 86_400;
const COURSE_DETAIL_TTL_SECONDS = 1_800;

export class CachedWalletGateway implements CoreWalletGateway {
  private readonly cache = new TtlCache();

  constructor(
    private readonly inner: CoreWalletGateway,
    private readonly ttls: CacheTtls,
  ) {}

  getAggregates(query: WalletAggregatesQuery): Promise<WalletAggregates> {
    // Rango que termina en un mes ya cerrado (to <= inicio del mes en curso): 24 h fijo; si no, CACHE_TTL_SECONDS_AGGREGATES.
    const closed = new Date(query.to).getTime() <= new Date(argentinaMonthStart(currentMonthYm(new Date()))).getTime();
    return this.cache.wrap(`${query.from}|${query.to}|${query.groupBy ?? ""}`, closed ? CLOSED_MONTH_TTL_SECONDS : this.ttls.aggregates, () =>
      this.inner.getAggregates(query),
    );
  }
}

export class CachedBackofficeGateway implements BackofficeGateway {
  private readonly cache = new TtlCache();

  constructor(
    private readonly inner: BackofficeGateway,
    private readonly ttls: CacheTtls,
  ) {}

  listSites() {
    return this.cache.wrap("sites", this.ttls.static, () => this.inner.listSites());
  }

  getUserDisplayName(userId: string) {
    return this.cache.wrap(`user:${userId}`, this.ttls.users, () => this.inner.getUserDisplayName(userId));
  }

  invalidateUser(userId: string): void {
    this.cache.delete(`user:${userId}`);
    this.inner.invalidateUser(userId);
  }

  // Rango que termina antes del mes en curso: 24 h (igual se puede revertir un sueldo viejo, pero es raro); si incluye el mes en
  // curso, CACHE_TTL_SECONDS_AGGREGATES, el mismo que los agregados de CORE con los que se compara.
  getPayrollSummary(fromYm: string, toYm: string) {
    const closed = toYm < currentMonthYm(new Date());
    return this.cache.wrap(`payroll:${fromYm}|${toYm}`, closed ? CLOSED_MONTH_TTL_SECONDS : this.ttls.aggregates, () =>
      this.inner.getPayrollSummary(fromYm, toYm),
    );
  }
}

export class CachedAcademicGateway implements AcademicGateway {
  private readonly cache = new TtlCache();

  constructor(
    private readonly inner: AcademicGateway,
    private readonly ttls: CacheTtls,
  ) {}

  listPeriods() {
    return this.cache.wrap("periods", this.ttls.static, () => this.inner.listPeriods());
  }
  listSites() {
    return this.cache.wrap("sites", this.ttls.static, () => this.inner.listSites());
  }
  listCareers() {
    return this.cache.wrap("careers", this.ttls.static, () => this.inner.listCareers());
  }
  listPlans(careerId: number | string) {
    return this.cache.wrap(`plans:${careerId}`, this.ttls.static, () => this.inner.listPlans(careerId));
  }
  listSubjects(planId: number | string) {
    return this.cache.wrap(`subjects:${planId}`, this.ttls.static, () => this.inner.listSubjects(planId));
  }

  // Cursos de un período cerrado: TTL estático; del período en curso: CACHE_TTL_SECONDS_COURSES.
  async listCourses(periodId: number | string): Promise<AcademicCourse[]> {
    const periods = await this.listPeriods().catch((): AcademicPeriod[] => []);
    const period = periods.find((candidate) => String(candidate.id) === String(periodId));
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Argentina/Buenos_Aires" });
    const closed = period !== undefined && period.fechaFin < today;
    return this.cache.wrap(`courses:${periodId}`, closed ? this.ttls.static : this.ttls.courses, () => this.inner.listCourses(periodId));
  }

  // Sin caché: sólo lo usa el script de backfill.
  listCourseResults(periodId: number | string, cursor?: string, limit?: number) {
    return this.inner.listCourseResults(periodId, cursor, limit);
  }

  getCourse(courseId: number | string) {
    return this.cache.wrap(`course:${courseId}`, COURSE_DETAIL_TTL_SECONDS, () => this.inner.getCourse(courseId));
  }
}
