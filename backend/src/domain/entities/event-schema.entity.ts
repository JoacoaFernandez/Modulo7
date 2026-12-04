// Domain entities: core business objects, independent of frameworks and infrastructure.

// Tipos de dato que puede llevar un campo de `data`. `date` es AAAA-MM-DD (sin hora); `datetime` es ISO 8601 con zona
// (`Z` u offset; occurredAt se normaliza a UTC al guardar); `money` es un decimal en texto sin exigir 2 decimales (se tolera un número); `decimal` es un monto tolerante (string decimal o número, sin exigir 2 decimales); `id` es un identificador opaco: texto no vacío o entero (se guarda como texto); `uuid` y `integer` se validan por formato.
export type FieldType =
  | "string"
  | "number"
  | "boolean"
  | "date"
  | "object"
  | "array"
  | "uuid"
  | "datetime"
  | "money"
  | "decimal"
  | "id"
  | "integer";

export interface FieldSpec {
  name: string;
  type: FieldType;
  required: boolean;
  description: string;
  // Valores admitidos cuando el campo es un enum de strings.
  oneOf?: readonly string[];
  // Rango admitido (inclusive) cuando el campo es `number` o `integer`.
  min?: number;
  max?: number;
  // Con type "array": admite una lista vacía (por defecto exige al menos un elemento).
  allowEmpty?: boolean;
  // Campos de cada elemento (type "array") o del objeto (type "object").
  fields?: readonly FieldSpec[];
  // Valor de ejemplo para armar los requests de Postman y la documentación.
  example?: unknown;
}
