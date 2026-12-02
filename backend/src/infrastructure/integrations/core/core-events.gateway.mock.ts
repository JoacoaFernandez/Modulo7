// CORE mock: event log desde mocks/core/events.json (array de filas del log, con el envelope en `payload`). Aplica los
// mismos filtros y la misma paginación que el real: más nuevo primero por `createdAt`, from incluido y to excluido,
// limit 1..500 (100 por defecto) y cursor opaco (acá, el offset en base64).
import { CoreEventLogItem, CoreEventsGateway, CoreEventsPage, CoreEventsQuery } from "../../../domain/gateways/core-events.gateway";
import { GatewayError } from "../../../domain/gateways/gateway-error";
import { MockFileStore } from "../mock/mock-file-store";

export class CoreEventsGatewayMock implements CoreEventsGateway {
  constructor(private readonly store: MockFileStore) {}

  async listEvents(query: CoreEventsQuery): Promise<CoreEventsPage> {
    const limit = query.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new GatewayError("core", 400, "EVENTS_INVALID_QUERY", "limit debe estar entre 1 y 500.");
    const from = query.from ? new Date(query.from).getTime() : undefined;
    const to = query.to ? new Date(query.to).getTime() : undefined;
    if (Number.isNaN(from) || Number.isNaN(to)) throw new GatewayError("core", 400, "EVENTS_INVALID_QUERY", "from y to deben ser fechas ISO-8601.");

    const all = ((await this.store.readOptional("core", "events.json")) as CoreEventLogItem[] | undefined) ?? [];
    const rows = all
      .filter((row) => !query.type || row.eventType === query.type)
      .filter((row) => !query.source || row.source === query.source)
      .filter((row) => !query.status || row.status === query.status)
      .filter((row) => {
        const at = new Date(String(row.createdAt)).getTime();
        return (from === undefined || at >= from) && (to === undefined || at < to);
      })
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

    const offset = query.cursor ? Number(Buffer.from(query.cursor, "base64url").toString("utf8")) : 0;
    if (!Number.isInteger(offset) || offset < 0) throw new GatewayError("core", 400, "EVENTS_INVALID_QUERY", "cursor inválido.");
    const next = offset + limit;

    return { items: rows.slice(offset, next), nextCursor: next < rows.length ? Buffer.from(String(next)).toString("base64url") : null };
  }
}
