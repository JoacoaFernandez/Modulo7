// Carga histórica desde el event log de CORE: pagina GET /internal/v1/events (limit=500, hasta nextCursor=null), desenvuelve
// `item.payload` (el envelope original; el resto de la fila son datos de CORE) y lo pasa por RecordEventUseCase (mismas
// validaciones e idempotencia por eventId que la cola: re-ejecutar no duplica). Con CORE_MOCK=true lee mocks/core/events.json.
//   npm run backfill:core -- [--from=2026-03-01] [--to=2026-12-01] [--source=backoffice] [--type=backoffice.location.upserted.v1] [--dry-run]
// `from` incluido y `to` excluido (fecha en que CORE recibió el evento). Sin filtros trae todo el log.
import "../src/shared/load-env";
import { RecordEventUseCase } from "../src/application/use-cases/record-event.use-case";
import { validateEnvelope } from "../src/domain/services/event-envelope-validator.service";
import { backofficeGateway, coreEventsGateway } from "../src/infrastructure/integrations/gateways";
import { inboxRepository } from "../src/infrastructure/repositories/inbox-repository.provider";
import { prisma } from "../src/infrastructure/prisma-client";
import { config } from "../src/shared/config";
import { EventValidationError } from "../src/shared/event-validation-error";

const PAGE_SIZE = 500;

function arg(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const query = { type: arg("type"), source: arg("source"), from: arg("from"), to: arg("to") };

  const recordEvent = new RecordEventUseCase(inboxRepository, {
    storeUnknown: config.events.inboxStoreUnknown,
    onUserChanged: (userId) => backofficeGateway.invalidateUser(userId),
  });
  // En dry-run se valida el envelope pero no se guarda: "valid" cuenta lo que se guardaría o descartaría según el catálogo.
  const counts = { stored: 0, duplicate: 0, ignored: 0, valid: 0, rejected: 0 };

  let cursor: string | undefined;
  do {
    const page = await coreEventsGateway.listEvents({ ...query, cursor, limit: PAGE_SIZE });
    for (const item of page.items) {
      const envelope = item?.payload;
      // Una fila sin envelope (payload ausente o no objeto) se cuenta como rechazada y se sigue.
      if (typeof envelope !== "object" || envelope === null || Array.isArray(envelope)) {
        counts.rejected++;
        console.warn(`Fila ${String(item?.eventId)} sin payload objeto (se omite).`);
        continue;
      }
      try {
        if (dryRun) {
          const validation = validateEnvelope(envelope);
          if ("problems" in validation) throw new EventValidationError(validation.problems);
          counts.valid++;
        } else {
          counts[await recordEvent.execute(envelope)]++;
        }
      } catch (error) {
        if (!(error instanceof EventValidationError)) throw error;
        counts.rejected++;
        console.warn(`Evento inválido (se omite): ${error.message}`);
      }
    }
    cursor = page.nextCursor ?? undefined;
    console.log(`${dryRun ? "[dry-run] " : ""}Procesados: ${JSON.stringify(counts)}`);
  } while (cursor);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
