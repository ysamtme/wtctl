import type { OperationDefinition, OperationFilter, OperationPage } from "./contracts.js";
import {
  operationMap,
  operationNotes,
  operationSummary,
  operationTopic,
  type OperationMap,
} from "./operation-map.js";

export interface OperationCard {
  readonly id: string;
  readonly topic: string;
  readonly effect: OperationDefinition["effect"];
  readonly description: string;
}
export interface CompactOperationPage {
  readonly operations: OperationCard[];
  readonly total: number;
  readonly nextCursor?: number;
  readonly cutBySize?: true;
  readonly hint: string;
}
function concise(value: string, maximum: number): string {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length <= maximum ? line : line.slice(0, maximum - 1) + "…";
}
/** Обзор остаётся небольшим; точные контракты даёт явный api describe. */
export function compactOperationPage(page: OperationPage, cursor = 0): CompactOperationPage {
  const operations: OperationCard[] = [];
  let used = 512;
  for (const operation of page.operations) {
    const card: OperationCard = {
      id: operation.id,
      topic: operationTopic(operation.id),
      effect: operation.effect,
      description: operationSummary(operation.id) ?? concise(operation.description, 200),
    };
    // Запас на отступы и запятые для CLI с форматированным JSON, а также для компактного JSON MCP.
    const bytes = Buffer.byteLength(JSON.stringify(card, null, 2), "utf8") + 64;
    if (operations.length > 0 && used + bytes > 16_000) break;
    operations.push(card);
    used += bytes;
  }
  const bounded = operations.length < page.operations.length;
  const nextCursor = bounded ? cursor + operations.length : page.nextCursor;
  return {
    operations,
    total: page.total,
    ...(nextCursor === undefined ? {} : { nextCursor }),
    ...(bounded ? { cutBySize: true as const } : {}),
    hint: page.total
      ? "Аргументы и ограничения одной операции: api.describe по её id."
      : "Ничего не найдено: query ищет точную подстроку в ID или описании, без разбивки на слова. Карта тем — вызов без аргументов.",
  };
}

export interface OperationHelp extends OperationCard {
  /** То, что строка обзора опускает: заметка определения, а без неё — описание реестра. */
  readonly details?: string;
  readonly inputSchema: Record<string, unknown>;
}
const PAYLOAD_FORMS: Readonly<Record<string, Record<string, unknown>>> = {
  binary: { description: 'Текст строкой или {base64:"…"} для двоичных данных.' },
  xml: { type: "string", description: "Текст XML." },
  "xml-box": { description: 'Значение строкой или {xml:"…"} для XML.' },
  "xml-element": { type: "string", description: "Текст XML одного элемента." },
};
/** Вид ветви в anyOf передачи одного payload: строка или обёртка с x-normalization; иначе undefined. */
function payloadBranchKind(branch: unknown): string | undefined {
  if (!branch || typeof branch !== "object" || Array.isArray(branch)) return undefined;
  const node = branch as Record<string, unknown>;
  if (typeof node["x-normalization"] === "string") return node["x-normalization"];
  if (
    node.type === "string" &&
    Object.keys(node).every((key) => key === "type" || key === "description")
  )
    return "string";
  return undefined;
}
function payloadForm(branches: readonly unknown[]): Record<string, unknown> | undefined {
  if (branches.length === 0) return undefined;
  const kinds = new Set<string>();
  for (const branch of branches) {
    const kind = payloadBranchKind(branch);
    if (kind === undefined) return undefined;
    kinds.add(kind);
  }
  if (kinds.has("binary")) return PAYLOAD_FORMS.binary;
  if (kinds.has("xml")) return PAYLOAD_FORMS.xml;
  if (kinds.has("xml-element") || kinds.has("xml-element-box")) return PAYLOAD_FORMS["xml-element"];
  if (kinds.has("xml-box"))
    return kinds.has("string") ? PAYLOAD_FORMS["xml-box"] : PAYLOAD_FORMS.xml;
  return undefined;
}
/** Варианты, различающиеся только способом передачи payload, сводятся в одну строку для вызова. */
function plainSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(plainSchema);
  if (!schema || typeof schema !== "object") return schema;
  const node = schema as Record<string, unknown>;
  if (typeof node["x-normalization"] === "string") {
    const form = PAYLOAD_FORMS[node["x-normalization"].replace(/-box$/, "")];
    if (form) return form;
  }
  if (Array.isArray(node.anyOf)) {
    const form = payloadForm(node.anyOf);
    if (form) return form;
  }
  return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, plainSchema(child)]));
}
/** Что нужно вызывающему для вызова одной операции; учёт реестра опущен. */
export function operationHelp(operation: OperationDefinition): OperationHelp {
  const summary = operationSummary(operation.id);
  const text = operation.description.replace(/\s+/g, " ").trim();
  const details = operationNotes(operation.id) ?? (summary && text !== summary ? text : undefined);
  return {
    id: operation.id,
    topic: operationTopic(operation.id),
    effect: operation.effect,
    description: summary ?? text,
    ...(details ? { details } : {}),
    inputSchema: plainSchema(operation.inputSchema) as Record<string, unknown>,
  };
}

/** Без выбора — фиксированный обзор по задачам, а не первая страница из 128 карточек. */
export function discoverOperations(
  list: (filter: OperationFilter) => OperationPage,
  filter: OperationFilter,
): OperationMap | CompactOperationPage {
  const selective = (["query", "topic", "group", "effect", "cursor"] as const).some(
    (key) => filter[key] !== undefined,
  );
  return selective ? compactOperationPage(list(filter), filter.cursor ?? 0) : operationMap();
}
