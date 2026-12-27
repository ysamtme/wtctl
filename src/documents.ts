import { createHash } from "node:crypto";
import { HcmError, inputObject, requiredString } from "./errors.js";
import { withoutFalseOffset } from "./query.js";
import {
  assertXmlCharacters as assertPlatformXmlCharacters,
  createPlatformXmlParser,
  createPlatformXmlBuilder,
  parseValidatedXml,
  validatePlatformXmlSource,
} from "./protocol/xml.js";

type Node = Record<string, unknown>;
const parser = createPlatformXmlParser({
  preserveOrder: true,
  ignoreAttributes: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  commentPropName: "#comment",
  cdataPropName: "#cdata",
});
const builder = createPlatformXmlBuilder({
  preserveOrder: true,
  ignoreAttributes: false,
  format: false,
  commentPropName: "#comment",
  cdataPropName: "#cdata",
  suppressEmptyNode: false,
});
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;
const TYPE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
function name(node: Node): string | undefined {
  return Object.keys(node).find(
    (key) => !key.startsWith("#") && !key.startsWith("?") && key !== ":@",
  );
}
function local(value: string): string {
  return value.split(":").at(-1)!;
}
function children(node: Node, key = name(node)): Node[] {
  if (key === undefined || !Array.isArray(node[key])) return [];
  return node[key] as Node[];
}
function hasExternalData(node: Node, descendants = true): boolean {
  const attributes = node[":@"];
  return (
    (!!attributes &&
      typeof attributes === "object" &&
      Object.keys(attributes).some((key) => /^@_EXT-OBJECT-ID$/i.test(key))) ||
    (descendants && children(node).some((child) => hasExternalData(child)))
  );
}
function assertXmlCharacters(source: string): void {
  try {
    assertPlatformXmlCharacters(source);
  } catch {
    throw new HcmError(
      "INVALID_XML",
      "В значении есть недопустимый символ: XML не принимает управляющие символы и непарные суррогаты.",
    );
  }
}
function assertXml(source: string): void {
  try {
    validatePlatformXmlSource(source);
  } catch (error) {
    const message = error instanceof Error ? error.message : "XML документа составлен с ошибкой.";
    throw new HcmError(
      "INVALID_XML",
      message.includes("DOCTYPE")
        ? "DOCTYPE и объявления ENTITY в XML документа не поддерживаются."
        : message.startsWith("Неверный XML:")
          ? "XML документа составлен с ошибкой."
          : message,
    );
  }
}
function compact(nodes: Node[], depth = 0): unknown {
  if (depth > 64) throw new HcmError("XML_DEPTH_LIMIT", "Вложенность документа больше 64 уровней.");
  const elements = nodes.filter((node) => name(node) !== undefined);
  if (elements.length === 0)
    return nodes
      .map(
        (node) =>
          node["#text"] ??
          (Array.isArray(node["#cdata"]) ? compact(node["#cdata"] as Node[], depth + 1) : ""),
      )
      .join("");
  // Поле со значением и вложенными элементами читается как значение: под ссылкой сервер
  // хранит `sd` — копию полей объекта, на который она указывает, и заполняет её сам.
  const text = nodes
    .map((node) => String(node["#text"] ?? ""))
    .join("")
    .trim();
  if (text !== "" || elements.every((node) => name(node) === "sd")) return text;
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const node of elements) {
    const key = name(node)!;
    const value = compact(children(node), depth + 1);
    if (Object.hasOwn(result, key)) {
      const existing = result[key];
      result[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
    } else result[key] = value;
  }
  return result;
}
/**
 * Документ в том виде, в каком он уходит на сервер. Перевод строки записывается символьной
 * ссылкой, а сервер принимает идущий за значением перевод за часть значения: ссылка, под
 * которой лежит `sd`, после этого не читается, и поле выпадает из сохранённого документа.
 * Отступы вокруг элементов — не данные, сервер раскладывает документ заново, поэтому их нет.
 */
function withoutIndentation(nodes: Node[]): Node[] {
  const elements = nodes.some((node) => name(node) !== undefined);
  return nodes.flatMap((node) => {
    const key = name(node);
    if (key !== undefined) return [{ ...node, [key]: withoutIndentation(children(node)) }];
    if (!elements || !Object.hasOwn(node, "#text")) return [node];
    const text = String(node["#text"])
      .replace(/^\s*\n\s*/, "")
      .replace(/\s*\n\s*$/, "");
    return text ? [{ ...node, "#text": text }] : [];
  });
}
function semantic(nodes: Node[]): unknown {
  const structural =
    nodes.some((node) => name(node) !== undefined) &&
    nodes.every((node) => !Object.hasOwn(node, "#text") || /^\s*$/.test(String(node["#text"])));
  return nodes
    .filter(
      (node) =>
        !(structural && Object.hasOwn(node, "#text") && /^\s*$/.test(String(node["#text"]))),
    )
    .map((node) => {
      const out: Node = Object.create(null) as Node;
      for (const [key, value] of Object.entries(node))
        out[key] = Array.isArray(value) ? semantic(value as Node[]) : value;
      return out;
    });
}
function preserveComments(existing: Node[], next: Node[]): Node[] {
  const hasComment = existing.some((node) => Object.hasOwn(node, "#comment"));
  if (!hasComment) return next;
  let splitIndex = existing.findIndex(
    (node) =>
      (Object.hasOwn(node, "#text") && String(node["#text"]).trim() !== "") ||
      Object.hasOwn(node, "#cdata") ||
      name(node) !== undefined,
  );
  if (splitIndex < 0) splitIndex = existing.length;
  const before = existing.slice(0, splitIndex).filter((node) => Object.hasOwn(node, "#comment"));
  const after = existing.slice(splitIndex).filter((node) => Object.hasOwn(node, "#comment"));
  return [...before, ...next, ...after];
}
function encodeValue(key: string, value: unknown, depth = 0): Node {
  if (!IDENTIFIER.test(key) || depth > 64)
    throw new HcmError(
      "INVALID_FIELD",
      "Недопустимое имя поля или вложенность больше 64 уровней.",
      undefined,
      {
        path: key,
      },
    );
  if (value === null) return { [key]: [] };
  if (typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
    if (
      typeof value === "number" &&
      (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))
    )
      throw new HcmError(
        "INVALID_FIELD_VALUE",
        "Число нельзя записать точно: оно не конечное или слишком большое. Большое целое передаётся строкой.",
        undefined,
        { path: key },
      );
    const text = String(value);
    assertXmlCharacters(text);
    return { [key]: [{ "#text": text }] };
  }
  if (value === undefined || Array.isArray(value))
    throw new HcmError(
      "INVALID_FIELD_VALUE",
      "Значение поля не задано или это массив в массиве. Вложенные поля задаёт объект, повторяющееся поле — массив значений.",
      undefined,
      { path: key },
    );
  const data = inputObject(value, key);
  const nested: Node[] = [];
  for (const [childKey, childValue] of Object.entries(data)) {
    if (Array.isArray(childValue))
      for (const item of childValue) nested.push(encodeValue(childKey, item, depth + 1));
    else nested.push(encodeValue(childKey, childValue, depth + 1));
  }
  return { [key]: nested };
}

/**
 * Ключ в пути находит свой элемент по тому же тексту, а у целого поля — и по тому же ID,
 * записанному иначе. type — TYPE поля в форме; undefined — форма не прочитана или поля в ней
 * нет, и тогда ID узнаётся по виду значения.
 */
const ID_TEXT = /^(?:0x[0-9a-f]{1,16}|[1-9]\d{0,19})$/i;
function sameKey(stored: unknown, key: string, type: string | undefined): boolean {
  const text = String(stored);
  return (
    text === key ||
    ((type === undefined || type === "integer") &&
      ID_TEXT.test(text) &&
      ID_TEXT.test(key) &&
      BigInt(text) === BigInt(key))
  );
}
/** Нормализация переводов строк XML 1.0 §2.11: CRLF и одиночный CR приводятся к LF. */
export function normalizeXmlLineEndings(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}
export interface SameDataOptions {
  /** Карта типов полей формы: нормализация CRLF/CR → LF применяется только к строковым полям. */
  readonly fieldTypes?: ReadonlyMap<string, string>;
  /** Текущий путь в документе (без индексов массивов) для поиска типа в fieldTypes. */
  readonly path?: string;
}

/**
 * Глубокое равенство данных без зависимости от порядка ключей объектов.
 * По умолчанию сравнение строгое; при передаче eol нормализует переводы строк XML только у строковых полей.
 * @internal
 */
export function sameData(left: unknown, right: unknown, eol?: SameDataOptions): boolean {
  if (left === right) return true;
  if (typeof left === "string" && typeof right === "string") {
    if (!eol) return false;
    const type = eol.path ? eol.fieldTypes?.get(eol.path) : undefined;
    if (type !== undefined && type !== "" && type !== "string") return false;
    return normalizeXmlLineEndings(left) === normalizeXmlLineEndings(right);
  }
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameData(item, right[index], eol))
    );
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        sameData(
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key],
          eol
            ? {
                ...(eol.fieldTypes ? { fieldTypes: eol.fieldTypes } : {}),
                path: eol.path ? `${eol.path}.${key}` : key,
              }
            : undefined,
        ),
    )
  );
}
/**
 * Записываемое значение совпадает с хранимым: ID в другой записи, логическое значение,
 * которое сервер хранит как 0 или 1, дата без смещения, переводы строк XML, структура с любым порядком ключей.
 */
function sameValue(
  stored: unknown,
  value: unknown,
  replacement: Node[],
  type: string | undefined,
  fieldTypes?: ReadonlyMap<string, string>,
  fieldPath?: string,
): boolean {
  if (typeof value === "boolean") return stored === String(value) || stored === (value ? "1" : "0");
  if (typeof value === "string" || typeof value === "number") {
    if (typeof stored !== "string") return false;
    const target = String(withoutFalseOffset(String(value)));
    if (typeof value === "string" && (type === undefined || type === "" || type === "string"))
      return (
        normalizeXmlLineEndings(stored) === normalizeXmlLineEndings(target) ||
        sameKey(stored, target, type)
      );
    return sameKey(stored, target, type);
  }
  const encoded =
    replacement.length === 1
      ? withoutFalseOffset(compact(children(replacement[0]!)))
      : replacement.map((node) => withoutFalseOffset(compact(children(node))));
  return sameData(encoded, stored, {
    ...(fieldTypes ? { fieldTypes } : {}),
    ...(fieldPath ? { path: fieldPath } : {}),
  });
}
const isPlain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const unwrapSingle = (v: unknown, other: unknown): unknown =>
  Array.isArray(v) && v.length === 1 && !Array.isArray(other) ? v[0] : v;
/** Эквивалентность значений в сводке diff: 1-элементный массив в XML равен одиночному элементу. */
function sameBrief(left: unknown, right: unknown): boolean {
  const l = unwrapSingle(left, right);
  const r = unwrapSingle(right, left);
  if (l === r) return true;
  if (typeof l === "string" && (typeof r === "boolean" || typeof r === "number"))
    return typeof r === "boolean" ? l === String(r) || l === (r ? "1" : "0") : l === String(r);
  if (typeof r === "string" && (typeof l === "boolean" || typeof l === "number"))
    return sameBrief(r, l);
  if (Array.isArray(l) && Array.isArray(r))
    return l.length === r.length && l.every((item, i) => sameBrief(item, r[i]));
  if (isPlain(l) && isPlain(r)) {
    const keys = Object.keys(l);
    return (
      keys.length === Object.keys(r).length &&
      keys.every((k) => Object.hasOwn(r, k) && sameBrief(l[k], r[k]))
    );
  }
  return false;
}
/** Запись изменения показывает скалярные значения и поля структуры; глубже — называет поля и считает списки. */
function brief(value: unknown, nested = false): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return `[${value.length} items]`;
  const entries = Object.entries(value);
  if (!nested) return Object.fromEntries(entries.map(([key, item]) => [key, brief(item, true)]));
  const keys = entries.map(([key, item]) =>
    Array.isArray(item) ? `${key}: ${item.length} items` : key,
  );
  return `{${keys.slice(0, 4).join(", ")}${keys.length > 4 ? ", …" : ""}}`;
}
/** Парная сводка before/after для заменённой структуры или списка: показывает изменившиеся поля и элементы. */
function briefDiff(before: unknown, after: unknown, depth = 0): [unknown, unknown] {
  if (depth >= 4) return [brief(before, true), brief(after, true)];
  const b = unwrapSingle(before, after);
  const a = unwrapSingle(after, before);
  const diffEntries = (
    rows: readonly (readonly [string, boolean, unknown, boolean, unknown])[],
    limit: number,
    nestedMissing: boolean,
    init?: readonly [readonly [string, unknown][], readonly [string, unknown][]],
  ): [Record<string, unknown>, Record<string, unknown>] | undefined => {
    const bPairs: [string, unknown][] = init ? [...init[0]] : [];
    const aPairs: [string, unknown][] = init ? [...init[1]] : [];
    let shown = 0;
    let omitted = 0;
    for (const [label, inB, bv, inA, av] of rows) {
      if (inB && inA && sameBrief(bv, av)) continue;
      if (shown >= limit) {
        omitted++;
        continue;
      }
      shown++;
      if (inB && inA) {
        const [bd, ad] = briefDiff(bv, av, depth + 1);
        bPairs.push([label, bd]);
        aPairs.push([label, ad]);
      } else if (inB) bPairs.push([label, brief(bv, nestedMissing)]);
      else aPairs.push([label, brief(av, nestedMissing)]);
    }
    if (shown === 0 && bPairs.length === 0) return undefined;
    if (omitted > 0) {
      bPairs.push(["…", `+${omitted}`]);
      aPairs.push(["…", `+${omitted}`]);
    }
    return [Object.fromEntries(bPairs), Object.fromEntries(aPairs)];
  };
  if (isPlain(b) && isPlain(a)) {
    const rows = [...new Set([...Object.keys(b), ...Object.keys(a)])].map(
      (k) => [k, Object.hasOwn(b, k), b[k], Object.hasOwn(a, k), a[k]] as const,
    );
    return diffEntries(rows, 10, depth > 0) ?? [brief(b, depth > 0), brief(a, depth > 0)];
  }
  if (Array.isArray(b) || Array.isArray(a)) {
    const bArr = Array.isArray(b) ? b : b === "" ? [] : [b];
    const aArr = Array.isArray(a) ? a : a === "" ? [] : [a];
    if (bArr.length === 1 && aArr.length === 1) {
      const [b0, a0] = briefDiff(bArr[0], aArr[0], depth + 1);
      return [[b0], [a0]];
    }
    const init: readonly [readonly [string, unknown][], readonly [string, unknown][]] | undefined =
      bArr.length === aArr.length
        ? undefined
        : [[["length", bArr.length]], [["length", aArr.length]]];
    const rows = Array.from(
      { length: Math.max(bArr.length, aArr.length) },
      (_, i) => [`[${i}]`, i < bArr.length, bArr[i], i < aArr.length, aArr[i]] as const,
    );
    return diffEntries(rows, 5, false, init) ?? [brief(b, depth > 0), brief(a, depth > 0)];
  }
  return [brief(b, depth > 0), brief(a, depth > 0)];
}
/** @internal */
export function patchSegments(path: string): RegExpExecArray[] {
  const parts = path.match(/[^.[\]]+(?:\[[^\]]*\])?/g) ?? [];
  const matches = parts.map((part) =>
    /^([A-Za-z_][A-Za-z0-9_:-]*)(?:\[(?:(\d+)|([A-Za-z_][A-Za-z0-9_:-]*)=([^\]]*))\])?$/.exec(part),
  );
  if (parts.join(".") !== path || matches.some((match) => match === null))
    throw new HcmError(
      "INVALID_PATCH_PATH",
      "Путь к полю записан неверно.",
      "Примеры пути: field, elem[0].field, list.item[code=abc].name (ключ и значение без внешних кавычек).",
      { path },
    );
  return matches as RegExpExecArray[];
}

/** @internal */
export interface DocumentSnapshot {
  readonly type: string;
  readonly xml: string;
  readonly fingerprint: string;
  readonly data: Record<string, unknown>;
  readonly formUrl?: string;
}
/** Одно изменение документа. Значения показаны как были и как записаны; у структуры — поля первого уровня, вложенное названо, а не скопировано. */
export interface PatchChange {
  /** set — значение записано, remove — путь удалён. */
  readonly op: "set" | "remove";
  /** Путь в документе. */
  readonly path: string;
  /** Значение до правки. */
  readonly before?: unknown;
  /** Значение после правки. */
  readonly after?: unknown;
}
/**
 * Сохраняет по порядку неизвестные элементы, атрибуты, комментарии и CDATA при правке путей.
 * @internal
 */
export class XmlDocument {
  private constructor(private root: Node) {}
  static parse(source: string): XmlDocument {
    assertXml(source);
    let nodes: Node[];
    try {
      nodes = parseValidatedXml(parser, source) as Node[];
    } catch {
      throw new HcmError(
        "INVALID_XML",
        "Не удалось разобрать XML документа: превышены ограничения разбора.",
      );
    }
    let roots = nodes.filter((node) => name(node) !== undefined);
    if (roots.length === 1 && local(name(roots[0]!)!) === "Envelope") {
      const body = children(roots[0]!).find((node) => local(name(node) ?? "") === "Body");
      const response =
        body &&
        children(body).find((node) => /(?:LoadDoc|GetDoc)Response$/.test(local(name(node) ?? "")));
      const data =
        response && children(response).find((node) => local(name(node) ?? "") === "Data");
      if (!data) throw new HcmError("DOCUMENT_RESPONSE", "В ответе сервера нет данных документа.");
      roots = children(data).filter((node) => name(node) !== undefined);
    }
    if (roots.length !== 1 || local(name(roots[0]!)!) === "Envelope")
      throw new HcmError("DOCUMENT_RESPONSE", "В ответе сервера не один документ XML.");
    return new XmlDocument(roots[0]!);
  }
  static create(type: string, data: Record<string, unknown>, formUrl?: string): XmlDocument {
    if (!TYPE_IDENTIFIER.test(type))
      throw new HcmError("INVALID_TYPE", "Недопустимое имя типа объекта.");
    const root = encodeValue(type, data);
    if (formUrl !== undefined) {
      const url = requiredString(formUrl, "formUrl");
      assertXmlCharacters(url);
      root[":@"] = { "@_SPXML-FORM": url };
    }
    return new XmlDocument(root);
  }
  /** Тип и адрес формы — без сборки XML, которую делает snapshot. */
  form(): Pick<DocumentSnapshot, "type" | "formUrl"> {
    const formUrl = (this.root[":@"] as Record<string, unknown> | undefined)?.["@_SPXML-FORM"];
    return { type: local(name(this.root)!), ...(typeof formUrl === "string" ? { formUrl } : {}) };
  }
  snapshot(): DocumentSnapshot {
    const xml = builder.build(withoutIndentation([this.root])) as string;
    assertXml(xml);
    const data = inputObject(compact(children(this.root)), "содержимое документа");
    return {
      ...this.form(),
      xml,
      data,
      fingerprint: createHash("sha256")
        .update(JSON.stringify(semantic([this.root])))
        .digest("hex"),
    };
  }
  /** types — TYPE полей формы по пути, как DataShape.types; без него ID узнаётся по виду. */
  patch(
    input: unknown,
    types?: ReadonlyMap<string, string>,
  ): {
    before: DocumentSnapshot;
    after: DocumentSnapshot;
    changes: PatchChange[];
    written: { path: string; value: unknown }[];
  } {
    const before = this.snapshot();
    const workingRoot = structuredClone(this.root);
    const operations = Array.isArray(input)
      ? input
      : Object.entries(inputObject(input, "patch")).map(([path, value]) => ({
          op: "set",
          path,
          value,
        }));
    if (operations.length > 1000)
      throw new HcmError("PATCH_LIMIT", "В одном patch не больше 1000 изменений.");
    const changes: PatchChange[] = [];
    const written: { path: string; value: unknown }[] = [];
    for (const raw of operations) {
      const operation = inputObject(raw, "элемент patch");
      const path = requiredString(operation.path, "path");
      const segments = patchSegments(path);
      const upTo = (count: number): string =>
        segments
          .slice(0, count)
          .map((part) => part[0])
          .join(".");
      // Тип поля по пути без номеров и ключей, как его называет форма.
      const typeOf = (count: number, child?: string): string | undefined =>
        types?.get(
          [
            ...segments.slice(0, count).map((part) => part[1]),
            ...(child === undefined ? [] : [child]),
          ].join("."),
        );
      let createdKeyedElement = false;
      // Элемент, созданный по пути, содержит только свой ключ: найденного в нём раньше не было.
      let created = false;
      if (operation.op !== "set" && operation.op !== "remove")
        throw new HcmError("INVALID_PATCH", "op: поддерживаются set и remove.");
      // Удалять нечего — значит, путь не тот: молча пропущенная опечатка выглядела бы как успех.
      const absent = (): HcmError =>
        new HcmError(
          "PATCH_PATH_MISSING",
          `remove: в документе нет ${path}.`,
          "Ничего не записано. Что есть в документе, показывает objects.get.",
          { path },
        );
      let parent = children(workingRoot);
      for (let index = 0; index < segments.length; index++) {
        const match = segments[index]!;
        const field = match[1]!;
        const position = match[2] === undefined ? undefined : Number(match[2]);
        const key = match[3];
        const keyValue = match[4]!;
        if (index === 0 && local(field) === "id")
          throw new HcmError("IMMUTABLE_ID", "ID объекта изменить нельзя.");
        const matches = parent
          .map((node, i) => ({ node, i }))
          .filter(
            (item) =>
              name(item.node) === field &&
              (key === undefined ||
                children(item.node).some(
                  (child) =>
                    name(child) === key &&
                    sameKey(compact(children(child)), keyValue, typeOf(index + 1, key)),
                )),
          );
        if (position === undefined && matches.length > 1)
          throw new HcmError(
            "AMBIGUOUS_PATCH",
            "Таких полей несколько: нужно указать номер элемента, например [0], или ключ [имя=значение], который есть только у одного.",
            operation.op === "remove" &&
              key === undefined &&
              index > 0 &&
              index === segments.length - 1
              ? `Чтобы убрать все элементы, нужно удалить сам список: remove ["${upTo(index)}"].`
              : undefined,
            { path },
          );
        let chosen = matches[position ?? 0];
        if (chosen && hasExternalData(chosen.node, index === segments.length - 1))
          throw new HcmError(
            "EXTERNAL_FIELD_REQUIRES_API",
            "Поле хранится отдельно от документа как большое поле.",
            "Клиент большие поля не меняет; обычное изменение документа сведения о таком поле не переписывает.",
            { path },
          );
        if (index < segments.length - 1) {
          if (!chosen && operation.op === "remove") throw absent();
          if (
            !chosen &&
            position === undefined &&
            (createdKeyedElement || segments.slice(index).some((part) => part[3] !== undefined))
          ) {
            const node = encodeValue(field, key === undefined ? {} : { [key]: keyValue });
            chosen = { node, i: parent.length };
            parent.push(node);
            created = true;
            createdKeyedElement ||= key !== undefined;
          }
          if (!chosen)
            throw new HcmError(
              "PATCH_PATH_MISSING",
              "В документе нет родительского поля.",
              `В документе нет ${upTo(index + 1)}: пустую структуру сервер не хранит. Нужно записать её целиком — {"${upTo(index + 1)}": {…}}; путь с ключом элемента списка, [ключ=значение], создаёт её сам.`,
              {
                path,
              },
            );
          parent = children(chosen.node);
          continue;
        }
        // Хранимое значение без смещения даты, которое пишет сервер, — так оно и показано в before.
        const stored =
          chosen && !created ? withoutFalseOffset(compact(children(chosen.node))) : undefined;
        if (operation.op === "remove") {
          if (!chosen) throw absent();
          parent.splice(chosen.i, 1);
        } else {
          if (!Object.hasOwn(operation, "value"))
            throw new HcmError("INVALID_PATCH", "Для set нужно value.", undefined, { path });
          if (key !== undefined) inputObject(operation.value, "значение элемента с ключом");
          // Элемент создан этим путём вместе с ключом: поле ключа получает то же значение.
          const made = segments[index - 1];
          if (
            created &&
            made?.[3] === field &&
            !sameKey(operation.value, made[4]!, typeOf(index + 1))
          )
            throw new HcmError(
              "INVALID_PATCH",
              "Ключ в значении не совпадает с ключом в пути.",
              "Элемент создан с ключом из пути: в значение нужно записать его же.",
              { path },
            );
          const replacement = Array.isArray(operation.value)
            ? operation.value.map((value) => encodeValue(field, value))
            : [encodeValue(field, operation.value)];
          if (
            key !== undefined &&
            !sameKey(
              inputObject(compact(children(replacement[0]!)), "значение элемента с ключом")[key],
              keyValue,
              typeOf(index + 1, key),
            )
          )
            throw new HcmError(
              "INVALID_PATCH",
              "Ключ в значении не совпадает с ключом в пути.",
              undefined,
              {
                path,
              },
            );
          // То же значение — не изменение: хранимый текст остаётся, в changes строки нет.
          if (
            stored !== undefined &&
            sameValue(
              stored,
              operation.value,
              replacement,
              typeOf(index + 1),
              types,
              segments
                .slice(0, index + 1)
                .map((part) => part[1])
                .join("."),
            )
          )
            continue;
          if (chosen) {
            if (replacement.length === 1) {
              if (chosen.node[":@"] !== undefined) replacement[0]![":@"] = chosen.node[":@"];
              const nextChildren = preserveComments(
                children(chosen.node),
                children(replacement[0]!),
              );
              if (nextChildren !== children(replacement[0]!)) replacement[0]![field] = nextChildren;
            }
            parent.splice(chosen.i, 1, ...replacement);
          } else {
            if (position !== undefined)
              throw new HcmError(
                "PATCH_INDEX_MISSING",
                "Элемента с таким номером нет.",
                undefined,
                {
                  path,
                },
              );
            parent.push(...replacement);
          }
        }
        const diff =
          stored !== undefined && operation.op === "set"
            ? briefDiff(stored, operation.value)
            : undefined;
        changes.push({
          op: operation.op,
          path,
          ...(diff
            ? { before: diff[0], after: diff[1] }
            : {
                ...(stored === undefined ? {} : { before: brief(stored) }),
                ...(operation.op === "set" ? { after: brief(operation.value) } : {}),
              }),
        });
        if (operation.op === "set") written.push({ path, value: operation.value });
      }
    }
    const after = new XmlDocument(workingRoot).snapshot();
    this.root = workingRoot;
    return { before, after, changes, written };
  }
}
