-- correlationId y causationId pasan a texto: los módulos mandan ids opacos ("job-123"), no sólo UUID (I-11).
ALTER TABLE "inbox_events" ALTER COLUMN "correlation_id" TYPE TEXT USING "correlation_id"::text;
ALTER TABLE "inbox_events" ALTER COLUMN "causation_id" TYPE TEXT USING "causation_id"::text;
