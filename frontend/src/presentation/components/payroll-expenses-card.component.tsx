// Presentation components: tarjeta "Gastos administrativos" del tablero financiero: sueldos brutos de Backoffice por puesto y
// becas de CORE, de toda la institución (sin filtro de sede).
import type { AdministrativeExpense, PayrollStats } from "@/domain/entities/analytics.entity";
import { SectionCard } from "./dashboard/section-card.component";
import { SectionHeader } from "./dashboard/section-header.component";
import { EmptyState } from "./dashboard/empty-state.component";
import { StackedBar } from "./charts/stacked-bar.component";
import { BarList, type BarListRow } from "./charts/bar-list.component";
import { formatCount, formatPercent } from "@/lib/format";

interface PayrollExpensesCardProps {
  month: string;
  expenses: AdministrativeExpense[];
  // null si Backoffice no respondió (el aviso sale arriba del tablero).
  payroll: PayrollStats | null;
}

interface Figure {
  label: string;
  value: string;
}

function FiguresGrid({ figures }: { figures: Figure[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-[#E6EAF0] pt-3.5 sm:grid-cols-4">
      {figures.map((figure) => (
        <div key={figure.label} className="flex flex-col gap-1">
          <dt className="text-[11px] leading-[1.3] text-[#6E7A90]">{figure.label}</dt>
          <dd className="text-[14px] font-semibold whitespace-nowrap text-[#16243C]">{figure.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PayrollExpensesCard({ month, expenses, payroll }: PayrollExpensesCardProps) {
  const expenseRows: BarListRow[] = expenses.map((expense) => ({
    key: expense.category,
    swatchColor: expense.color,
    primaryLabel: expense.category,
    valueLabel: expense.formattedAmount,
    secondaryValueLabel: formatPercent(expense.percentage),
  }));

  const renderBody = () => {
    if (!payroll) return <EmptyState message="No se pudieron leer los sueldos de Backoffice para este período" />;
    if (!expenses.some((expense) => expense.amount > 0)) {
      return <EmptyState message="Todavía no hay sueldos ni becas registrados para este período" />;
    }

    // Lo que se devolvió o quedó pendiente sólo aparece si hay algo.
    const figures: Figure[] = [
      { label: "Sueldo bruto", value: payroll.formattedGross },
      { label: "Descuentos", value: payroll.formattedDeductions },
      { label: "Neto", value: payroll.formattedNet },
      { label: "Pagado", value: payroll.formattedPaid },
      ...(payroll.reversed > 0 ? [{ label: "Devuelto", value: payroll.formattedReversed }] : []),
      ...(payroll.pending > 0 ? [{ label: "Pendiente de pago", value: payroll.formattedPending }] : []),
    ];
    return (
      <>
        <StackedBar
          segments={expenses.map((expense) => ({ key: expense.category, color: expense.color, widthPercent: expense.percentage }))}
        />
        <BarList rows={expenseRows} columns="1fr 96px 52px" />
        {payroll.salaries === 0 && (
          <p className="mt-3 text-[11px] leading-[1.4] text-[#6E7A90]">Todavía no hay sueldos liquidados en {month}.</p>
        )}
        {payroll.salaries > 0 && (
          <div className="mt-4">
            <FiguresGrid figures={figures} />
            <p className="mt-3 text-[11px] leading-[1.4] text-[#6E7A90]">
              {formatCount(payroll.salaries)} sueldos de {formatCount(payroll.people)} personas. Egresos y Balance usan lo
              acreditado en las wallets de CORE (el neto pagado).
            </p>
          </div>
        )}
      </>
    );
  };

  return (
    <SectionCard className="px-5 py-[18px]">
      <SectionHeader title="Gastos administrativos" description={`${month} · sueldos brutos (Backoffice) y becas (CORE)`} />
      {renderBody()}
    </SectionCard>
  );
}
