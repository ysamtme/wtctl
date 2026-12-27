import { createRequire as __wtctlRequire } from "node:module";
const require = __wtctlRequire(import.meta.url);
import {
  HcmError,
  operationMap,
  operationNotes,
  operationSummary,
  operationTopic
} from "./chunk-2ZKTWVY2.js";

// src/guide-topics.ts
var GUIDE_TOPICS = [
  "start",
  "queries",
  "objects",
  "scripts",
  "logs",
  "files",
  "cli-sdk",
  "errors"
];

// src/guide.ts
function guideTopics() {
  return GUIDE_TOPICS.slice();
}
function connectionNote(settings) {
  if (settings?.environment)
    return [
      "- подключение этого сервера задано переменными окружения в его записи; команде и скрипту они не видны: задай `WTCTL_URL`, `WTCTL_USERNAME`, `WTCTL_PASSWORD` в их оболочке или создай файл подключений командой `config init`"
    ];
  const { configPath, connection } = settings ?? {};
  if (configPath === void 0 && connection === void 0) return [];
  const options = [
    ...configPath === void 0 ? [] : [`--config "${configPath}"`],
    ...connection === void 0 ? [] : [`--connection ${connection}`]
  ].join(" ");
  const fields = [
    ...configPath === void 0 ? [] : [`configPath: ${JSON.stringify(configPath)}`],
    ...connection === void 0 ? [] : [`connection: "${connection}"`]
  ].join(", ");
  return [
    `- подключение: команде добавь \`${options}\`, в скрипте — \`loadConfig({ ${fields} })\``
  ];
}
function movingCopy(script) {
  if (/[\\/]_npx[\\/]/.test(script)) return "кэше npx";
  if (/[\\/]plugins[\\/]cache[\\/]/.test(script)) return "копии плагина";
  return void 0;
}
function onThisComputer(local) {
  const copy = movingCopy(local.script);
  return [
    "## На этом компьютере",
    "",
    `- Node.js: \`${local.node}\``,
    `- файл команды: \`${local.script}\``,
    ...copy ? [
      `- этот путь лежит в ${copy} и меняется при обновлении: для вызовов сейчас годится, в скрипт для регулярного запуска пиши \`npx -y wtctl\`, а SDK ставь в проект: \`npm install wtctl\``
    ] : [],
    "- вызов команды, если `wtctl` нет в `PATH`: Node.js, файл команды, затем аргументы, например `status`",
    ...local.sdk ? [`- SDK: \`import { loadConfig, withHcmClient, unwrap } from "${local.sdk}";\``] : [],
    ...connectionNote(local.settings)
  ].join("\n");
}
async function guide(topic = "start", local) {
  const index = GUIDE_TOPICS.indexOf(topic);
  if (index < 0)
    throw new HcmError(
      "UNKNOWN_GUIDE_TOPIC",
      "В гайде нет такой темы.",
      `Темы: ${GUIDE_TOPICS.join(", ")}.`
    );
  const { GUIDE_PAGES } = await import("./guide-texts-GQNE6HNO.js");
  const page = GUIDE_PAGES[index];
  return local && topic === "cli-sdk" ? { ...page, text: `${page.text}

${onThisComputer(local)}` } : page;
}

// src/operation-help.ts
function concise(value, maximum) {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length <= maximum ? line : line.slice(0, maximum - 1) + "…";
}
function compactOperationPage(page, cursor = 0) {
  const operations = [];
  let used = 512;
  for (const operation of page.operations) {
    const card = {
      id: operation.id,
      topic: operationTopic(operation.id),
      effect: operation.effect,
      description: operationSummary(operation.id) ?? concise(operation.description, 200)
    };
    const bytes = Buffer.byteLength(JSON.stringify(card, null, 2), "utf8") + 64;
    if (operations.length > 0 && used + bytes > 16e3) break;
    operations.push(card);
    used += bytes;
  }
  const bounded = operations.length < page.operations.length;
  const nextCursor = bounded ? cursor + operations.length : page.nextCursor;
  return {
    operations,
    total: page.total,
    ...nextCursor === void 0 ? {} : { nextCursor },
    ...bounded ? { cutBySize: true } : {},
    hint: page.total ? "Аргументы и ограничения одной операции: api.describe по её id." : "Ничего не найдено: query ищет точную подстроку в ID или описании, без разбивки на слова. Карта тем — вызов без аргументов."
  };
}
var PAYLOAD_FORMS = {
  binary: { description: 'Текст строкой или {base64:"…"} для двоичных данных.' },
  xml: { type: "string", description: "Текст XML." },
  "xml-box": { description: 'Значение строкой или {xml:"…"} для XML.' },
  "xml-element": { type: "string", description: "Текст XML одного элемента." }
};
function payloadBranchKind(branch) {
  if (!branch || typeof branch !== "object" || Array.isArray(branch)) return void 0;
  const node = branch;
  if (typeof node["x-normalization"] === "string") return node["x-normalization"];
  if (node.type === "string" && Object.keys(node).every((key) => key === "type" || key === "description"))
    return "string";
  return void 0;
}
function payloadForm(branches) {
  if (branches.length === 0) return void 0;
  const kinds = /* @__PURE__ */ new Set();
  for (const branch of branches) {
    const kind = payloadBranchKind(branch);
    if (kind === void 0) return void 0;
    kinds.add(kind);
  }
  if (kinds.has("binary")) return PAYLOAD_FORMS.binary;
  if (kinds.has("xml")) return PAYLOAD_FORMS.xml;
  if (kinds.has("xml-element") || kinds.has("xml-element-box")) return PAYLOAD_FORMS["xml-element"];
  if (kinds.has("xml-box"))
    return kinds.has("string") ? PAYLOAD_FORMS["xml-box"] : PAYLOAD_FORMS.xml;
  return void 0;
}
function plainSchema(schema) {
  if (Array.isArray(schema)) return schema.map(plainSchema);
  if (!schema || typeof schema !== "object") return schema;
  const node = schema;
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
function operationHelp(operation) {
  const summary = operationSummary(operation.id);
  const text = operation.description.replace(/\s+/g, " ").trim();
  const details = operationNotes(operation.id) ?? (summary && text !== summary ? text : void 0);
  return {
    id: operation.id,
    topic: operationTopic(operation.id),
    effect: operation.effect,
    description: summary ?? text,
    ...details ? { details } : {},
    inputSchema: plainSchema(operation.inputSchema)
  };
}
function discoverOperations(list, filter) {
  const selective = ["query", "topic", "group", "effect", "cursor"].some(
    (key) => filter[key] !== void 0
  );
  return selective ? compactOperationPage(list(filter), filter.cursor ?? 0) : operationMap();
}

// src/version.ts
var VERSION = "0.9.0";

export {
  guideTopics,
  guide,
  operationHelp,
  discoverOperations,
  VERSION
};
