// Backoffice mock: mocks/backoffice/sites.json (respuesta completa, sin paginar), users/<userId>.json y payroll-summary/<AAAA-MM>.json
// (un archivo = un item de un mes; el mock arma la respuesta con los meses pedidos y completa en cero los que no tienen archivo).
import { BackofficeGateway, BackofficeSite, PayrollMonth, PayrollSummary } from "../../../domain/gateways/backoffice.gateway";
import { nextMonthYm } from "../../../domain/services/wallet-range.service";
import { GatewayError } from "../../../domain/gateways/gateway-error";
import { MockFileStore } from "../mock/mock-file-store";
import { displayName } from "./backoffice.gateway.http";

export class BackofficeGatewayMock implements BackofficeGateway {
  constructor(private readonly store: MockFileStore) {}

  // Siempre la lista completa; se ignoran status/cursor/limit.
  async listSites(): Promise<BackofficeSite[]> {
    const content = await this.store.readRequired("backoffice", "sites.json");
    const items = Array.isArray(content) ? content : (content as { items?: unknown }).items;
    if (!Array.isArray(items)) {
      throw new GatewayError("backoffice", 500, "MOCK_INVALID_JSON", 'mocks/backoffice/sites.json debe ser { "items": [...], "nextCursor": null }.');
    }
    return items as BackofficeSite[];
  }

  async getUserDisplayName(userId: string): Promise<string | null> {
    const key = this.store.key("backoffice", userId);
    try {
      const user = await this.store.readOrNotFound("backoffice", `users/${key}.json`, "Usuario");
      return displayName(user as { firstName?: string; lastName?: string });
    } catch (error) {
      if (error instanceof GatewayError && error.status === 404) return null;
      throw error;
    }
  }

  invalidateUser(): void {}

  async getPayrollSummary(fromYm: string, toYm: string): Promise<PayrollSummary> {
    const items: PayrollMonth[] = [];
    for (let ym = fromYm; ym <= toYm && items.length < 24; ym = nextMonthYm(ym)) {
      const content = await this.store.readOptional("backoffice", `payroll-summary/${this.store.key("backoffice", ym)}.json`);
      items.push(content === undefined ? emptyPayrollMonth(ym) : ({ ...(content as PayrollMonth), period: ym }));
    }
    return { currency: "ARS", from: fromYm, to: toYm, generatedAt: new Date().toISOString(), items };
  }
}

// Mes sin liquidaciones: todo en cero, como lo devuelve Backoffice.
export function emptyPayrollMonth(period: string): PayrollMonth {
  return {
    period,
    people: 0,
    salaries: 0,
    gross: "0.00",
    deductions: "0.00",
    net: "0.00",
    paid: "0.00",
    reversed: "0.00",
    pending: "0.00",
    concepts: [],
    byJob: [],
    byCategory: [],
    bySite: [],
  };
}
