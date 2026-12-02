// CORE: event log (GET /internal/v1/events, permiso events:read), sólo para el script de backfill.
// `from` incluido y `to` excluido (ISO-8601, fecha en que CORE recibió el evento); `limit` 1..500 (default 100);
// orden de más nuevo a más viejo; `cursor` opaco (el `nextCursor` de la página anterior).
export interface CoreEventsQuery {
  type?: string;
  source?: string;
  status?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

// Una fila del log de CORE: datos propios de CORE (eventId, eventType, source, status, createdAt...) y el envelope
// original publicado por el módulo en `payload`.
export interface CoreEventLogItem {
  eventId?: string;
  eventType?: string;
  source?: string;
  status?: string;
  createdAt?: string;
  payload?: unknown;
  [key: string]: unknown;
}

export interface CoreEventsPage {
  items: CoreEventLogItem[];
  // null en la última página.
  nextCursor: string | null;
}

export interface CoreEventsGateway {
  listEvents(query: CoreEventsQuery): Promise<CoreEventsPage>;
}
