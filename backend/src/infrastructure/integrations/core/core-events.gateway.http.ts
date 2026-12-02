// CORE real: GET /internal/v1/events (permiso events:read). Responde { items, nextCursor }: cada ítem es una fila del log
// de CORE (eventId, eventType, source, status, createdAt...) con el envelope original en `payload`. El desenvolver el
// payload es del script de backfill; acá sólo se pagina.
import { CoreEventLogItem, CoreEventsGateway, CoreEventsPage, CoreEventsQuery } from "../../../domain/gateways/core-events.gateway";
import { GatewayError } from "../../../domain/gateways/gateway-error";
import { HttpClient } from "../http/http-client";

export class CoreEventsGatewayHttp implements CoreEventsGateway {
  constructor(private readonly http: HttpClient) {}

  async listEvents(query: CoreEventsQuery): Promise<CoreEventsPage> {
    const body = await this.http.request<{ items?: CoreEventLogItem[]; nextCursor?: string | null }>({
      path: "/internal/v1/events",
      query: { ...query },
    });
    if (!body || !Array.isArray(body.items)) {
      throw new GatewayError("core", 502, "INVALID_RESPONSE", "CORE devolvió un events sin items.");
    }
    return { items: body.items, nextCursor: body.nextCursor ?? null };
  }
}
