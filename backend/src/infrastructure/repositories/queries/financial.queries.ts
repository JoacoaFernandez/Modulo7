// Queries del tablero financiero sobre inbox_events (tienda y comedor) y wallet_balance_snapshots. Montos en ARS.
// Ingresos, egresos y sueldos no salen de acá: vienen de `aggregates` de CORE (docs/INTEGRACION.md, 6.2).
import { Prisma, PrismaClient } from "@prisma/client";
import { argentinaMonth, MonthRange, siteFilter } from "./query-helpers";

export interface ProductRow {
  productId: string;
  productName: string;
  category: string | null;
  units: number;
  revenue: number;
}

export interface DiningRow {
  siteId: string;
  ym: string;
  revenue: number;
  tickets: number;
}

// Productos del mes: ítems de store.purchase.completed.v1 agrupados por productId (nombre y categoría de la última
// compra). Con sede elegida sólo cuentan las compras que traen ese siteId (es opcional en el evento).
export async function queryTopProducts(prisma: PrismaClient, month: MonthRange, siteId: string | null): Promise<ProductRow[]> {
  const rows = await prisma.$queryRaw<{ product_id: string; product_name: string; category: string | null; units: number; revenue: number }[]>`
    WITH lines AS (
      SELECT e.occurred_at, item->>'productId' AS product_id, item->>'productName' AS product_name,
        NULLIF(item->>'category', '') AS category,
        (item->>'quantity')::numeric AS quantity,
        -- Monto del ítem: subtotal si viene; Tienda (G5) no lo manda y entonces es unitPrice × quantity.
        COALESCE((item->>'subtotal')::numeric, (item->>'unitPrice')::numeric * (item->>'quantity')::numeric, 0) AS subtotal
      FROM inbox_events e, jsonb_array_elements(e.data->'items') AS item
      WHERE e.event_type = 'store.purchase.completed.v1'
        AND e.occurred_at >= ${month.start}::timestamptz AND e.occurred_at < ${month.end}::timestamptz
        ${siteFilter(siteId, Prisma.sql`e.data->>'siteId'`)}
    )
    SELECT product_id,
      (array_agg(product_name ORDER BY occurred_at DESC))[1] AS product_name,
      (array_agg(category ORDER BY occurred_at DESC) FILTER (WHERE category IS NOT NULL))[1] AS category,
      SUM(quantity)::float8 AS units, SUM(subtotal)::float8 AS revenue
    FROM lines
    GROUP BY product_id`;

  return rows.map((row) => ({
    productId: row.product_id,
    productName: row.product_name,
    category: row.category,
    units: row.units,
    revenue: row.revenue,
  }));
}

// Facturación y tickets de comedor por sede y mes. Definición de G4 (Comedor):
//   facturado = compras (dining.purchase.completed.v1, DINING_PURCHASE) + reservas cobradas (DINING_RESERVATION) − reintegros.
// El reintegro es la devolución completa cuando la persona asiste (dining.attendance.recorded.v1, con `refundAmount`
// opcional: si no viene es el monto de la reserva) y se descuenta en el mes de la ASISTENCIA (hora Argentina), no en el
// de la reserva. Si el usuario cancela o no se presenta (reason "NO_SHOW") el cobro queda: la reserva se sigue
// facturando (R4.3: sólo se restituye si se presenta). La única cancelación que Comedor reintegra es la baja del
// usuario (reason "USER_DISABLED"): esa sí deja de facturarse (I-40, re-test de G8 del 04/12).
// Reserva cobrada: creada en el rango y sin cancelación reintegrada (cruce por reservationId, sin límite de fecha). Tickets =
// reservas cobradas no reintegradas por completo + compras; ticket promedio = facturación / tickets. Las compras se pueden
// excluir con DINING_INCLUDE_PURCHASES (dashboard.config.ts) y los reintegros con DINING_REVENUE_NET_OF_ATTENDANCE=false
// (por defecto true). Sin filtro de sede: el tablero muestra todas las sedes y el filtro sólo resalta.
export async function queryDiningRevenue(
  prisma: PrismaClient,
  from: string,
  to: string,
  netOfAttendance: boolean,
  includePurchases: boolean,
): Promise<DiningRow[]> {
  const rows = await prisma.$queryRaw<{ site_id: string; ym: string; revenue: number; tickets: number }[]>`
    WITH res AS (
      SELECT DISTINCT ON (data->>'reservationId')
        data->>'reservationId' AS reservation_id, data->>'siteId' AS site_id,
        (data->>'amount')::numeric AS amount, occurred_at
      FROM inbox_events
      WHERE event_type = 'dining.reservation.created.v1'
      ORDER BY data->>'reservationId', occurred_at
    ),
    charged AS (
      SELECT r.* FROM res r
      WHERE NOT EXISTS (SELECT 1 FROM inbox_events c
                        WHERE c.event_type = 'dining.reservation.cancelled.v1'
                          AND c.data->>'reservationId' = r.reservation_id
                          AND c.data->>'reason' = 'USER_DISABLED')
    ),
    refunds AS (
      SELECT DISTINCT ON (r.reservation_id)
        r.reservation_id, r.site_id, r.amount,
        LEAST(COALESCE(NULLIF(a.data->>'refundAmount', '')::numeric, r.amount), r.amount) AS refund,
        COALESCE(NULLIF(a.data->>'attendedAt', '')::timestamptz, a.occurred_at) AS refunded_at
      FROM charged r
      JOIN inbox_events a ON a.event_type = 'dining.attendance.recorded.v1' AND a.data->>'reservationId' = r.reservation_id
      WHERE ${netOfAttendance ? Prisma.sql`TRUE` : Prisma.sql`FALSE`}
      ORDER BY r.reservation_id, a.occurred_at
    ),
    lines AS (
      SELECT r.site_id, r.occurred_at, r.amount AS revenue,
             NOT EXISTS (SELECT 1 FROM refunds f WHERE f.reservation_id = r.reservation_id AND f.refund >= r.amount) AS is_ticket
      FROM charged r
      WHERE r.occurred_at >= ${from}::timestamptz AND r.occurred_at < ${to}::timestamptz
      UNION ALL
      SELECT f.site_id, f.refunded_at AS occurred_at, -f.refund AS revenue, FALSE AS is_ticket
      FROM refunds f
      WHERE f.refunded_at >= ${from}::timestamptz AND f.refunded_at < ${to}::timestamptz
      ${
        includePurchases
          ? Prisma.sql`UNION ALL
      SELECT p.site_id, p.occurred_at, p.total AS revenue, TRUE AS is_ticket
      FROM (
        SELECT DISTINCT ON (data->>'purchaseId')
          data->>'siteId' AS site_id, (data->>'total')::numeric AS total, occurred_at
        FROM inbox_events
        WHERE event_type = 'dining.purchase.completed.v1'
          AND occurred_at >= ${from}::timestamptz AND occurred_at < ${to}::timestamptz
        ORDER BY data->>'purchaseId', occurred_at
      ) p`
          : Prisma.empty
      }
    )
    SELECT l.site_id, ${argentinaMonth(Prisma.sql`l.occurred_at`)} AS ym,
           COALESCE(SUM(l.revenue), 0)::float8 AS revenue, COUNT(*) FILTER (WHERE l.is_ticket)::int AS tickets
    FROM lines l
    GROUP BY l.site_id, ym`;

  return rows.map((row) => ({ siteId: row.site_id, ym: row.ym, revenue: row.revenue, tickets: row.tickets }));
}

// Sedes con alguna reserva (o compra, si se cuentan) de comedor en cualquier fecha: las que tienen servicio.
export async function queryDiningSites(prisma: PrismaClient, includePurchases: boolean): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ site_id: string }[]>`
    SELECT DISTINCT data->>'siteId' AS site_id
    FROM inbox_events
    WHERE (event_type = 'dining.reservation.created.v1'
           ${includePurchases ? Prisma.sql`OR event_type = 'dining.purchase.completed.v1'` : Prisma.empty})
      AND data->>'siteId' IS NOT NULL`;

  return rows.map((row) => row.site_id);
}

// Saldo vigente por mes (AAAA-MM) de los snapshots que toma el job sobre `aggregates`.
export async function queryBalanceSnapshots(prisma: PrismaClient, months: string[]): Promise<Map<string, number>> {
  const rows = await prisma.walletBalanceSnapshot.findMany({ where: { month: { in: months } } });
  return new Map(rows.map((row) => [row.month, Number(row.outstandingBalance.toString())]));
}
