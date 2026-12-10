// Arma el tablero financiero (docs/INTEGRACION.md, 6.2): ingresos y egresos salen de `aggregates` de CORE (un solo llamado con
// groupBy=month para toda la ventana), el saldo de los snapshots (y el de cierre del mes elegido), los gastos administrativos de los
// totales de sueldos de Backoffice (bruto) más las becas de CORE, y productos y comedor de eventos del inbox.
// Si una fuente falla, los bloques afectados salen vacíos ("—") con un warning; nunca números inventados.
import { PrismaClient } from "@prisma/client";
import { createDelta, createNeutralDelta, Delta } from "../../../domain/entities/delta.value-object";
import {
  AdministrativeExpense,
  DiningRevenue,
  FinancialStats,
  MonthlyBalancePoint,
  PayrollFigures,
  PayrollStats,
  TopSellingProduct,
} from "../../../domain/entities/financial-stats.entity";
import { FinancialFilters } from "../../../domain/entities/filters.entity";
import { KpiCard } from "../../../domain/entities/kpi.value-object";
import { Period } from "../../../domain/entities/period.entity";
import { Site } from "../../../domain/entities/site.entity";
import { BackofficeGateway, PayrollMonth, PayrollOpening } from "../../../domain/gateways/backoffice.gateway";
import { CoreWalletGateway, WalletAggregateGroup, WalletAggregates } from "../../../domain/gateways/core-wallet.gateway";
import { periodWindow } from "../../../domain/services/period-catalog.service";
import { walletMonthsQuery } from "../../../domain/services/wallet-range.service";
import {
  DINING_INCLUDE_PURCHASES,
  EXPENSE_CONCEPTS,
  INCOME_CONCEPTS,
  PAYROLL_JOBS,
  PAYROLL_OTHER_JOB_COLOR,
  REVERSAL_CONCEPTS,
  SERIES_LENGTH,
  TOP_PRODUCTS_LIMIT,
} from "../../config/dashboard.config";
import {
  ProductRow,
  queryBalanceSnapshots,
  queryDiningRevenue,
  queryDiningSites,
  queryTopProducts,
} from "../queries/financial.queries";
import { MonthRange, parseMonthId } from "../queries/query-helpers";
import { capitalize, count, findSite, growth, indexOfPeriod, money, percentage, shortMonth, toMillions } from "./format";
import { SourceMeta } from "./source-meta.builder";
import { WarningCollector } from "./warning-collector";

export const SITE_SCOPE_NOTE = "Saldo, ingresos, egresos y sueldos son institucionales: CORE no los distingue por sede.";

export interface FinancialContext {
  sites: Site[];
  months: Period[];
  wallet: CoreWalletGateway;
  // Totales de sueldos (gastos administrativos).
  backoffice: BackofficeGateway;
  warnings: WarningCollector;
  // DINING_REVENUE_NET_OF_ATTENDANCE: la facturación del comedor descuenta también lo restituido por asistencia.
  diningNetOfAttendance: boolean;
  now: Date;
  meta: SourceMeta;
}

function monthRange(month: Period): MonthRange {
  const range = parseMonthId(month.id);
  if (!range) throw new Error(`Mes inválido en el catálogo: ${month.id}`);

  return range;
}

const sumGroups = (groups: readonly WalletAggregateGroup[], type: string, keys: readonly string[]): number =>
  groups.filter((group) => group.type === type && keys.includes(group.key)).reduce((total, group) => total + Number(group.total), 0);

// Reversas (I-33, CORE): un movimiento revertido sigue entero en su grupo original y la reversa va aparte con
// `originalConcept` y `reverses`. Neto de un concepto = total del grupo menos las reversas de ese concepto que actuaron
// sobre ese lado (CREDIT: sueldo revertido, le quitó plata; DEBIT: reembolso, se la devolvió). Una reversa sin `reverses`
// se asigna por el concepto (egreso → CREDIT, ingreso → DEBIT). Las `reverses: CREDIT` no son ingresos ni reembolsos:
// sólo descuentan el crédito original.
function reversalSide(group: WalletAggregateGroup): "CREDIT" | "DEBIT" | undefined {
  if (group.reverses) return group.reverses;
  if (group.originalConcept === undefined) return undefined;
  if (EXPENSE_CONCEPTS.some((concept) => concept.key === group.originalConcept)) return "CREDIT";
  if (INCOME_CONCEPTS.includes(group.originalConcept)) return "DEBIT";
  return undefined;
}

const reversedOf = (groups: readonly WalletAggregateGroup[], side: "CREDIT" | "DEBIT", key: string): number =>
  groups
    .filter((group) => group.type === "REVERSAL" && group.originalConcept === key && reversalSide(group) === side)
    .reduce((total, group) => total + Number(group.total), 0);

// Neto de un concepto del lado `side` (nunca negativo).
export const netOfConcept = (groups: readonly WalletAggregateGroup[], side: "CREDIT" | "DEBIT", key: string): number =>
  Math.max(0, sumGroups(groups, side, [key]) - reversedOf(groups, side, key));

// Reversas de formato viejo (REFUND sin originalConcept): se restan del total de ingresos como antes.
const legacyReversals = (groups: readonly WalletAggregateGroup[]): number =>
  groups.filter((group) => group.type === "REVERSAL" && REVERSAL_CONCEPTS.includes(group.key) && group.originalConcept === undefined).reduce((total, group) => total + Number(group.total), 0);

// Cifras de un mes en ARS; `available: false` = CORE no respondió ese mes.
interface MonthFigures {
  available: boolean;
  income: number;
  expense: number;
  aggregates: WalletAggregates | null;
}

function figuresOf(aggregates: WalletAggregates | null): MonthFigures {
  if (!aggregates) return { available: false, income: 0, expense: 0, aggregates: null };

  // Ingresos: cobros de servicios (DEBIT) netos de sus devoluciones (REVERSAL con reverses DEBIT), más las devoluciones
  // viejas sin originalConcept, sin bajar de 0. Egresos: sueldos y becas (CREDIT) netos de sus reversas (reverses CREDIT).
  const groups = aggregates.groups;
  const income = Math.max(0, INCOME_CONCEPTS.reduce((total, key) => total + netOfConcept(groups, "DEBIT", key), 0) - legacyReversals(groups));
  const expense = EXPENSE_CONCEPTS.reduce((total, concept) => total + netOfConcept(groups, "CREDIT", concept.key), 0);
  return { available: true, income, expense, aggregates };
}

interface MonthPoint {
  figures: MonthFigures;
  // Millones de ARS; null si no hay snapshot de ese mes.
  balance: number | null;
  income: number;
  expense: number;
}

// Resultado operativo: margen sobre ingresos (0 sin ingresos).
const margin = (point: MonthPoint) => (point.income === 0 ? 0 : ((point.income - point.expense) / point.income) * 100);

// KPIs del mes elegido contra el anterior; sin mes anterior (o sin dato en él), los deltas quedan neutros.
function buildKpis(current: MonthPoint, previous: MonthPoint | undefined): KpiCard[] {
  const available = current.figures.available;
  const comparable = previous?.figures.available === true && available;
  const change = (now: number, before: number | undefined, inverted = false): Delta =>
    comparable && before !== undefined ? createDelta(growth(now, before), { suffix: "%", inverted }) : createNeutralDelta({ suffix: "%" });
  const marginDelta =
    comparable && current.income > 0 && previous!.income > 0
      ? createDelta(margin(current) - margin(previous!), { suffix: "%" })
      : createNeutralDelta({ suffix: "%" });
  const balanceDelta =
    current.balance !== null && previous?.balance != null && previous.balance !== 0
      ? createDelta(growth(current.balance, previous.balance), { suffix: "%" })
      : createNeutralDelta({ suffix: "%" });

  return [
    {
      id: "accumulated-balance",
      label: "Saldo acumulado",
      value: current.balance ?? 0,
      formattedValue: current.balance === null ? "—" : money(current.balance),
      unit: "ARS",
      delta: balanceDelta,
      ...(current.balance === null ? { note: "Sin snapshot del saldo de CORE para este mes: sólo hay historia desde que corre el job." } : {}),
    },
    {
      id: "period-income",
      label: "Ingresos del período",
      value: current.income,
      formattedValue: available ? money(current.income) : "—",
      unit: "ARS",
      delta: change(current.income, previous?.income),
      note: "Cobros de servicios (tienda, comedor, multas, eventos) menos devoluciones.",
    },
    {
      id: "period-expenses",
      label: "Egresos del período",
      value: current.expense,
      formattedValue: available ? money(current.expense) : "—",
      unit: "ARS",
      // Que los egresos suban es malo: la semántica del chip va invertida.
      delta: change(current.expense, previous?.expense, true),
      note: "Sueldos y becas acreditados.",
    },
    {
      id: "operating-result",
      label: "Resultado operativo",
      value: available ? margin(current) : 0,
      formattedValue: available ? `${margin(current).toFixed(1)}%` : "—",
      unit: "",
      delta: marginDelta,
    },
  ];
}

export async function buildFinancialStats(prisma: PrismaClient, filters: FinancialFilters, context: FinancialContext): Promise<FinancialStats> {
  const site = findSite(context.sites, filters.siteId);
  const siteId = site.isAggregate ? null : site.id;
  const { months, warnings } = context;

  const current = indexOfPeriod(months, filters.month, "periodo");
  const previous = Math.max(0, current - 1);
  const selected = monthRange(months[current]);
  const previousRange = monthRange(months[previous]);
  const window = periodWindow(months, current, SERIES_LENGTH);

  // Una sola llamada con groupBy=month para toda la ventana (la última es el mes elegido): los grupos se reparten por
  // `month` (mes argentino) y, como `to` es el inicio del mes siguiente al elegido, el saldo es el de su cierre. Un mes sin
  // grupos es un mes sin movimientos; si CORE falla, ningún mes tiene dato (un solo aviso).
  const windowYms = window.map((month) => monthRange(month).ym);
  const readWindow = async (): Promise<WalletAggregates | null> => {
    const query = walletMonthsQuery(windowYms[0], windowYms[windowYms.length - 1], "month");
    const read = await warnings.guard("core", "los agregados de wallet", () => context.wallet.getAggregates(query), null);
    return read.value;
  };
  const byMonth = (body: WalletAggregates | null, ym: string): WalletAggregates | null =>
    body && { ...body, groups: body.groups.filter((group) => group.month === ym) };

  const [windowBody, snapshots, productRows, diningRows, diningSites, payrollRead] = await Promise.all([
    readWindow(),
    queryBalanceSnapshots(prisma, windowYms),
    queryTopProducts(prisma, selected, siteId),
    queryDiningRevenue(prisma, previousRange.start, selected.end, context.diningNetOfAttendance, DINING_INCLUDE_PURCHASES),
    queryDiningSites(prisma, DINING_INCLUDE_PURCHASES),
    warnings.guard("backoffice", "el resumen de sueldos", () => context.backoffice.getPayrollSummary(selected.ym, selected.ym), null),
  ]);

  // Serie mensual en millones. Saldo: el mes elegido toma el de CORE al cierre del mes (el `to` de la consulta; si el mes
  // está en curso, el de hoy); los anteriores salen de los snapshots (los completa el backfill del job).
  const points: MonthPoint[] = window.map((month, index) => {
    const figures = figuresOf(byMonth(windowBody, windowYms[index]));
    const isSelected = index === window.length - 1;
    const closing = isSelected && windowBody && windowBody.walletCount > 0 ? Number(windowBody.outstandingBalance) : undefined;
    const balance = closing ?? snapshots.get(windowYms[index]);

    return {
      figures,
      balance: balance === undefined ? null : toMillions(balance),
      income: toMillions(figures.income),
      expense: toMillions(figures.expense),
    };
  });
  const monthlyBalance: MonthlyBalancePoint[] = window.map((month, index) => {
    const point = points[index];
    const available = point.figures.available;
    const result = point.income - point.expense;

    return {
      month: month.id,
      shortMonth: shortMonth(month),
      income: point.income,
      expense: point.expense,
      result,
      balance: point.balance,
      formattedIncome: available ? money(point.income) : "—",
      formattedExpense: available ? money(point.expense) : "—",
      formattedResult: available ? money(result) : "—",
      formattedBalance: point.balance === null ? "—" : money(point.balance),
      isSelected: month.id === filters.month,
    };
  });
  const selectedPoint = points[points.length - 1];
  const kpis = buildKpis(selectedPoint, current > 0 ? points[points.length - 2] : undefined);

  // Gastos administrativos del mes: sueldos brutos de Backoffice por puesto y becas de CORE (netas de reversas), con su % sobre la
  // suma; sólo los de total > 0. Sin Backoffice no se muestra nada (las becas solas darían una composición engañosa).
  const selectedGroups = selectedPoint.figures.aggregates?.groups ?? [];
  const payrollMonth = payrollRead.value?.items.find((item) => item.period === selected.ym) ?? null;
  const payroll = payrollRead.value ? buildPayrollStats(payrollMonth) : null;
  const scholarship = EXPENSE_CONCEPTS.find((concept) => concept.key === "SCHOLARSHIP");
  const expenseAmounts = payroll
    ? [
        ...(payrollMonth?.byJob ?? []).map((row) => {
          const job = PAYROLL_JOBS.find((candidate) => candidate.job === row.job);
          return { category: job?.category ?? row.job, color: job?.color ?? PAYROLL_OTHER_JOB_COLOR, amount: Number(row.gross) };
        }),
        ...(scholarship
          ? [{ category: scholarship.category, color: scholarship.color, amount: netOfConcept(selectedGroups, "CREDIT", scholarship.key) }]
          : []),
      ].filter((concept) => concept.amount > 0)
    : [];
  const totalExpenses = expenseAmounts.reduce((total, concept) => total + concept.amount, 0);
  const administrativeExpenses: AdministrativeExpense[] = expenseAmounts.map(({ category, color, amount }) => ({
    category,
    percentage: percentage(amount, totalExpenses),
    amount: toMillions(amount),
    formattedAmount: money(toMillions(amount)),
    color,
  }));

  // Productos del mes: dos rankings con el mismo límite, por unidades y por facturación; ambos desempatan por nombre.
  const toTopProduct = (row: ProductRow): TopSellingProduct => ({
    productName: row.productName,
    category: row.category ? capitalize(row.category) : "Sin categoría",
    unitsSold: Math.round(row.units),
    revenue: toMillions(row.revenue),
    formattedRevenue: money(toMillions(row.revenue)),
  });
  const byName = (a: ProductRow, b: ProductRow) => a.productName.localeCompare(b.productName, "es");
  const topSellingProducts = productRows
    .filter((row) => row.units > 0)
    .sort((a, b) => b.units - a.units || byName(a, b))
    .slice(0, TOP_PRODUCTS_LIMIT)
    .map(toTopProduct);
  const topRevenueProducts = productRows
    .filter((row) => row.units > 0)
    .sort((a, b) => b.revenue - a.revenue || byName(a, b))
    .slice(0, TOP_PRODUCTS_LIMIT)
    .map(toTopProduct);

  // Comedores: una fila por sede de Backoffice. El filtro de sede sólo resalta, no recorta. Una sede sin ninguna
  // reserva registrada se muestra sin servicio.
  const withService = new Set(diningSites);
  const diningRevenues: DiningRevenue[] = context.sites
    .filter((candidate) => !candidate.isAggregate)
    .map((candidate): DiningRevenue => {
      const hasService = withService.has(candidate.id);
      const forMonth = (ym: string) => diningRows.find((row) => row.siteId === candidate.id && row.ym === ym);
      const now = forMonth(selected.ym);
      const before = previous === current ? undefined : forMonth(previousRange.ym);
      const revenue = now?.revenue ?? 0;
      const tickets = now?.tickets ?? 0;
      const averageTicket = tickets > 0 ? revenue / tickets : 0;

      return {
        siteName: candidate.name,
        revenue: toMillions(revenue),
        formattedRevenue: hasService ? money(toMillions(revenue)) : "—",
        ticketsCount: tickets,
        averageTicket,
        formattedAverageTicket: hasService ? `$ ${count(Math.round(averageTicket))}` : "—",
        delta:
          now && before && before.revenue > 0
            ? createDelta(growth(now.revenue, before.revenue), { suffix: "%" })
            : createNeutralDelta({ suffix: "%" }),
        hasService,
        note: hasService ? "" : "Sin reservas de comedor registradas",
        isSelected: site.isAggregate || site.id === candidate.id,
      };
    });

  return {
    siteName: site.name,
    month: filters.month,
    previousMonth: months[previous].id,
    kpis,
    monthlyBalance,
    administrativeExpenses,
    payroll,
    topSellingProducts,
    topRevenueProducts,
    diningRevenues,
    siteScopeNote: site.isAggregate ? null : SITE_SCOPE_NOTE,
    ...(warnings.warnings ? { warnings: warnings.warnings } : {}),
    ...context.meta,
  };
}

// Montos de una apertura de sueldos (texto con dos decimales) a millones con su formato.
function payrollFigures(row: Pick<PayrollOpening, "salaries" | "gross" | "deductions" | "net">): PayrollFigures {
  const gross = toMillions(Number(row.gross));
  const deductions = toMillions(Number(row.deductions));
  const net = toMillions(Number(row.net));
  return {
    salaries: row.salaries,
    gross,
    deductions,
    net,
    formattedGross: money(gross),
    formattedDeductions: money(deductions),
    formattedNet: money(net),
  };
}

// Sueldos del mes de toda la institución; un mes que Backoffice no devolvió cuenta como sin liquidaciones (en cero).
function buildPayrollStats(month: PayrollMonth | null): PayrollStats {
  const zero = { salaries: 0, gross: "0", deductions: "0", net: "0" };
  const paid = toMillions(Number(month?.paid ?? 0));
  const reversed = toMillions(Number(month?.reversed ?? 0));
  const pending = toMillions(Number(month?.pending ?? 0));
  return {
    ...payrollFigures(month ?? zero),
    people: month?.people ?? 0,
    paid,
    reversed,
    pending,
    formattedPaid: money(paid),
    formattedReversed: money(reversed),
    formattedPending: money(pending),
  };
}
