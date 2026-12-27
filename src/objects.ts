import { randomUUID } from "node:crypto";
import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { patchSegments, sameData, XmlDocument, type PatchChange } from "./documents.js";
import {
  HcmError,
  inputObject,
  isSimilarName,
  requiredString,
  scalar,
  similarHint,
} from "./errors.js";
import type { HcmServer } from "./hcm-server.js";
import { isMcpLocalFileContext, readLocalUtf8File } from "./local-file.js";
import { loginFailed } from "./native/gateway.js";
import { WriteOutcome } from "./write-outcome.js";
import { WsHcmApiError } from "./protocol/error.js";
import { findXmlNode, buildXml, type XmlObject } from "./protocol/xml.js";
import { parseUrl } from "./protocol/transport.js";
import {
  parsePhysicalDocumentId,
  resolvePhysicalDocumentLocation,
  validateDbName,
} from "./protocol/physical-documents.js";
import {
  cleanXmlValue,
  hasStructure,
  identifier,
  projectFields,
  queryPage,
  withoutFalseOffset,
} from "./query.js";
import { serverDatabases, type SchemaReader } from "./schema.js";
import { withRepeated, type DataShape } from "./schema-form.js";
import { readServerInfo } from "./server-info.js";
import { isServerDate, verifyFields, verifyRemovals } from "./verification.js";
import type { BinaryResult } from "./contracts.js";

function isBinary(value: unknown): value is BinaryResult {
  return (
    !!value &&
    typeof value === "object" &&
    "kind" in value &&
    value.kind === "binary" &&
    "bytes" in value &&
    value.bytes instanceof Uint8Array
  );
}
/** Документ объекта приходит текстом UTF-8; другие байты — файл, а не документ. */
function documentText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new HcmError("INVALID_XML", "XML документа — не текст UTF-8.");
  }
}
/** Читает patchFiles в UTF-8 (с проверкой конфликтов с patch/remove) и объединяет с patch. */
async function resolvePatchWithFiles(
  patch: unknown,
  remove: unknown,
  rawFiles: unknown,
): Promise<unknown> {
  if (rawFiles === undefined) return patch;
  const entries = Object.entries(inputObject(rawFiles, "patchFiles")).map(([field, file]) => {
    if (!field)
      throw new HcmError(
        "INVALID_ARGUMENT",
        "patchFiles: путь поля не может быть пустым.",
        undefined,
        {
          path: "patchFiles",
        },
      );
    return [field, requiredString(file, `patchFiles.${field}`)] as const;
  });
  if (patch !== undefined && !Array.isArray(patch)) inputObject(patch, "patch");
  const patchPaths = new Set(
    Array.isArray(patch)
      ? patch
          .map((item) =>
            item && typeof item === "object" ? (item as { path?: unknown }).path : undefined,
          )
          .filter((path): path is string => typeof path === "string")
      : patch && typeof patch === "object"
        ? Object.keys(patch)
        : [],
  );
  const removePaths = new Set(
    Array.isArray(remove) ? remove.filter((item): item is string => typeof item === "string") : [],
  );
  for (const [source, set, hint] of [
    ["patch", patchPaths, "Для каждого поля нужно выбрать один источник: patch или patchFiles."],
    [
      "remove",
      removePaths,
      "Поле нельзя одновременно удалять через remove и записывать из файла через patchFiles.",
    ],
  ] as const) {
    const dup = entries.map(([field]) => field).filter((field) => set.has(field));
    if (dup.length)
      throw new HcmError(
        "INVALID_ARGUMENT",
        `Путь задан одновременно в ${source} и patchFiles: ${dup.join(", ")}.`,
        hint,
        {
          fields: dup,
        },
      );
  }
  if (!entries.length) return patch;
  const mcp = isMcpLocalFileContext();
  const loadedEntries: [string, string][] = [];
  for (const [path, filePath] of entries) {
    loadedEntries.push([path, await readLocalUtf8File(filePath, { mcp, details: { path } })]);
  }
  if (patch === undefined) return Object.fromEntries(loadedEntries);
  if (Array.isArray(patch))
    return [...patch, ...loadedEntries.map(([path, value]) => ({ op: "set", path, value }))];
  return Object.fromEntries([
    ...Object.entries(patch as Record<string, unknown>),
    ...loadedEntries,
  ]);
}
/** Что записать и какие пути удалить — одним списком операций, который принимает документ. */
function patchInput(patch: unknown, remove: unknown, resave = false): unknown {
  if (remove === undefined) {
    if (patch === undefined) {
      if (resave) return [];
      throw new HcmError(
        "INVALID_ARGUMENT",
        "Нужно указать patch, remove или оба (либо patchFiles).",
      );
    }
    return patch;
  }
  if (!Array.isArray(remove) || remove.some((path) => typeof path !== "string"))
    throw new HcmError("INVALID_ARGUMENT", "remove: нужен список путей.");
  const set = Array.isArray(patch)
    ? patch
    : Object.entries(inputObject(patch ?? {}, "patch")).map(([path, value]) => ({
        op: "set",
        path,
        value,
      }));
  return [...set, ...remove.map((path: string) => ({ op: "remove", path }))];
}

/** Предпросмотр создания объекта: поля, форма и база проверены, объект не создан. */
export interface CreatePreviewData {
  /** Запрошен предпросмотр: ничего не записано и ID не выделялся. */
  readonly preview: true;
  /** Тип объекта. */
  readonly type: string;
  /** Адрес формы типа. */
  readonly formUrl: string;
  /** База сервера, в которую пойдёт запись. */
  readonly dbName: string;
  /** Поля из data, которые сервер заполняет сам при сохранении: записанное значение он, скорее всего, заменит. */
  readonly serverFilled?: string[];
}
/** Запись возвращает сводку, а не копию документа; нужны поля — прочитать объект. */
export interface CreatedObjectData {
  /** ID нового объекта, 0x…. */
  readonly id: string;
  /** Тип объекта. */
  readonly type: string;
  /** Адрес документа. */
  readonly url: string;
  /** Отпечаток записанного документа: expectedFingerprint для правки. */
  readonly fingerprint: string;
  /** ID записи в журнале записей mutations.jsonl. */
  readonly mutationId: string;
  /** Исход записи: подтверждена. */
  readonly mutationOutcome: "confirmed";
}
/** Ничего не записано: запрошен предпросмотр или правка ничего не меняет (noop). */
export interface PatchPreviewData {
  /** Запрошен предпросмотр. */
  readonly preview: boolean;
  /** Правка ничего не меняет, и resave не задан. */
  readonly noop: boolean;
  /** Что изменила бы правка. */
  readonly changes: PatchChange[];
  /** Отпечаток документа сейчас: expectedFingerprint для записи. */
  readonly fingerprint: string;
  /** Поля правки, которые сервер заполняет сам при сохранении: записанное значение он, скорее всего, заменит. */
  readonly serverFilled?: string[];
}
/** Ответ patch, когда правка записана. */
export interface PatchedObjectData {
  /** ID объекта. */
  readonly id?: string;
  /** Тип объекта. */
  readonly type: string;
  /** Адрес документа. */
  readonly url: string;
  /** Отпечаток записанного документа. */
  readonly fingerprint: string;
  /** Что изменено. */
  readonly changes: PatchChange[];
  /** Поля верхнего уровня вне правки, которые сервер сам изменил при сохранении. */
  readonly serverChanged?: string[];
  /** ID записи в журнале записей mutations.jsonl. */
  readonly mutationId: string;
  /** Исход записи: подтверждена. */
  readonly mutationOutcome: "confirmed";
}
/** Ответ delete. */
export interface DeletedObjectData {
  /** ID удалённого объекта. */
  readonly id?: string;
  /** ID записи в журнале записей mutations.jsonl. */
  readonly mutationId: string;
  /** Исход записи: подтверждена. */
  readonly mutationOutcome: "confirmed";
  /** Чем проверено удаление: server — ответом сервера, catalog — объекта больше нет в каталоге. */
  readonly verification: "server" | "catalog";
  /** Каталог, по которому проверено удаление. */
  readonly catalog?: string;
}
/** Ошибка удаления одного объекта в пакетном delete({ ids }). */
export interface BatchDeletedObjectError {
  /** ID объекта, который не удалось удалить. */
  readonly id: string;
  /** Причина отказа. */
  readonly error: {
    /** Код ошибки: PLATFORM_SOAP-FAULT, TYPE_MISMATCH, CATALOG_MISMATCH… */
    readonly code: string;
    /** Что случилось. */
    readonly message: string;
  };
}
/** Ответ пакетного delete({ ids }). */
export interface BatchDeletedObjectsData {
  /** Итог по каждому ID в порядке ids: DeletedObjectData или {id, error}. */
  readonly items: (DeletedObjectData | BatchDeletedObjectError)[];
  /** Сколько ID запрошено. */
  readonly total: number;
  /** Сколько объектов удалено. */
  readonly deleted: number;
  /** Сколько объектов не удалено. */
  readonly failed: number;
  /** Пояснение к неудавшимся элементам. */
  readonly hint?: string;
}
const missingLoadErrors = new WeakSet<object>();
const missingObjectMetas = new WeakSet<object>();
/** @internal */
export const isMissingLoadError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && missingLoadErrors.has(error);
/** @internal */
export const markMissingObjectMeta = (meta: object): void => void missingObjectMetas.add(meta);
/** @internal */
export const isMissingObjectMeta = (meta: object): boolean => missingObjectMetas.has(meta);

/**
 * Объекты сервера: чтение, создание, правка и удаление одного документа, с журналом записей.
 * @internal
 */
export class ServerObjects {
  constructor(
    private readonly server: Pick<HcmServer, "call" | "read" | "applicationInfo">,
    private readonly schema: Pick<
      SchemaReader,
      | "documentShape"
      | "catalogShape"
      | "requireType"
      | "documentForm"
      | "typeFormUrl"
      | "serverReads"
    >,
    /** Журнал записей: папка с mutations.jsonl и его предел в байтах, 0 — без предела. */
    private readonly journalFile: { readonly directory: string; readonly maxBytes: number },
  ) {}

  /** Один объект по id или url, как отвечает objects.get. */
  async get(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const loaded = await this.load(args);
    const snapshot = loaded.document.snapshot();
    const data = withoutFalseOffset(projectFields(snapshot.data, args.fields)) as Record<
      string,
      unknown
    >;
    const absent = Array.isArray(args.fields)
      ? (args.fields as string[]).filter((field) => !Object.hasOwn(data, field))
      : [];
    // Форма отличает повторяющийся элемент от одиночного, а пустое поле — от неверного имени.
    const shape =
      absent.length || hasStructure(data)
        ? await this.schema.documentShape(snapshot.type, snapshot.formUrl).catch(() => undefined)
        : undefined;
    // Поле, которое сервер вычисляет для каталога (fullname), в документе не хранится.
    const row = await this.catalogRow(snapshot.type, loaded.url, loaded.id, absent);
    const unknownFields = shape?.fields.size
      ? absent.filter((field) => !shape.fields.has(field) && !row.known.has(field))
      : [];
    // Запрошенное, известное форме или каталогу и без значения — пустое, а не забытое.
    const emptyFields = shape?.fields.size
      ? absent.filter(
          (field) => !unknownFields.includes(field) && !Object.hasOwn(row.values, field),
        )
      : [];
    return {
      ...(loaded.id === undefined ? {} : { id: loaded.id }),
      type: snapshot.type,
      url: loaded.url,
      data: shape ? withRepeated(data, shape.repeated) : data,
      ...(Object.keys(row.values).length ? { fromCatalog: row.values } : {}),
      ...(emptyFields.length ? { emptyFields } : {}),
      ...(unknownFields.length ? { unknownFields } : {}),
      fingerprint: snapshot.fingerprint,
      ...(snapshot.formUrl === undefined ? {} : { formUrl: snapshot.formUrl }),
    };
  }
  private async resolveDbName(dbName: unknown, info?: Record<string, unknown>): Promise<string> {
    if (dbName !== undefined) return validateDbName(requiredString(dbName, "dbName"), "dbName");
    const appInfo = info ?? (await this.server.applicationInfo().catch(() => undefined));
    return typeof appInfo?.default_db_name === "string" && appInfo.default_db_name
      ? validateDbName(appInfo.default_db_name, "default_db_name")
      : "wt_data";
  }
  async load(
    args: Record<string, unknown>,
  ): Promise<{ document: XmlDocument; url: string; id: string | undefined }> {
    const expectedType = args.type === undefined ? undefined : identifier(args.type, "type");
    const explicitDb =
      args.dbName === undefined
        ? undefined
        : validateDbName(requiredString(args.dbName, "dbName"), "dbName");
    if (args.url !== undefined && explicitDb !== undefined)
      throw new HcmError(
        "INVALID_ARGUMENT",
        "dbName не задаётся вместе с url: адрес уже называет базу.",
      );
    let requested: ReturnType<typeof resolvePhysicalDocumentLocation> | undefined;
    let url: string;
    if (args.url !== undefined) {
      requested =
        args.id === undefined
          ? undefined
          : resolvePhysicalDocumentLocation(requiredString(args.id, "id"));
      url = requiredString(args.url, "url");
      if (requested) {
        const urlId = parsePhysicalDocumentId(url);
        if (
          urlId !== undefined &&
          BigInt(resolvePhysicalDocumentLocation(urlId).objectId) !== BigInt(requested.objectId)
        )
          throw new HcmError(
            "TARGET_MISMATCH",
            `Адрес документа — объекта ${urlId}, а не того, что в id.`,
            "Нужно передать id и url одного объекта или что-то одно.",
          );
      }
    } else {
      const idLexeme = requiredString(args.id, "id");
      // Проверка формата ID до сетевого запроса за именем основной базы.
      resolvePhysicalDocumentLocation(idLexeme);
      const dbName = await this.resolveDbName(explicitDb);
      requested = resolvePhysicalDocumentLocation(idLexeme, dbName);
      url = requested.url;
    }
    let response: unknown;
    try {
      response = await this.server.call("native.lds.loadDoc", {
        url,
        useBinaryResponse: true,
      });
    } catch (error) {
      if (
        error instanceof WsHcmApiError &&
        !loginFailed(error) &&
        error.status === 500 &&
        (error.kind === "soap-fault" || error.kind === "http")
      ) {
        missingLoadErrors.add(error);
      }
      throw error;
    }
    let document: XmlDocument;
    try {
      document = XmlDocument.parse(
        isBinary(response)
          ? documentText(response.bytes)
          : buildXml(findXmlNode(response, "Data") as XmlObject),
      );
    } catch (error) {
      if (args.url === undefined || !(error instanceof HcmError)) throw error;
      throw new HcmError(
        error.code,
        error.message,
        "Если по адресу не документ объекта: файл читает files.read, поля формы — schema.get с url.",
      );
    }
    const snapshot = document.snapshot();
    // У некоторых штатных типов в документе нет <id> или он пуст: тогда ID задаёт адрес хранилища.
    const documentId =
      typeof snapshot.data.id === "string" && snapshot.data.id !== ""
        ? snapshot.data.id
        : undefined;
    const id = documentId ?? parsePhysicalDocumentId(url);
    if (requested) {
      if (id === undefined)
        throw new HcmError(
          "TARGET_MISMATCH",
          "В документе нет ID, и адрес его не называет: сверить его с id нечем.",
          "Нужно передать что-то одно: id или url.",
        );
      if (BigInt(resolvePhysicalDocumentLocation(id).objectId) !== BigInt(requested.objectId))
        throw new HcmError(
          "TARGET_MISMATCH",
          `${documentId === undefined ? "Адрес документа" : "Прочитанный документ"} — объекта ${id}, а не того, что в id.`,
          args.url === undefined
            ? undefined
            : "Нужно передать id и url одного объекта или что-то одно.",
        );
    }
    if (expectedType !== undefined && snapshot.type !== expectedType)
      throw new HcmError(
        "TYPE_MISMATCH",
        `Тип объекта — ${snapshot.type}, а не ${expectedType}.`,
        undefined,
        { actualType: snapshot.type },
      );
    return { document, url, id };
  }
  private async journal(entry: Record<string, unknown>): Promise<void> {
    const { directory, maxBytes } = this.journalFile;
    const path = join(directory, "mutations.jsonl");
    await mkdir(directory, { recursive: true });
    // Размер смотрится прямо перед переименованием, чтобы второй процесс, увидевший переполнение
    // одновременно, не переименовал уже новый короткий файл. Процесс, который пишет в этот миг,
    // допишет строку в mutations.1.jsonl: строки не теряются.
    if (maxBytes && ((await stat(path).catch(() => undefined))?.size ?? 0) > maxBytes)
      await rename(path, join(directory, "mutations.1.jsonl")).catch(() => {});
    await appendFile(path, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
  }
  private async resolveCatalog(type: string, documentUrl?: string): Promise<string | undefined> {
    const info = await this.server.applicationInfo();
    let dbName = typeof info.default_db_name === "string" ? info.default_db_name : undefined;
    // Адрес, который не разбирается как URL, базу не называет.
    const url = documentUrl ? parseUrl(documentUrl) : null;
    if (url?.protocol === "x-local:") dbName = url.hostname;
    const catalogs = serverDatabases(info).find((db) => db.id === dbName)?.catalogs ?? [];
    const named = (value: Record<string, unknown>, objectType: string, id?: string): boolean =>
      value.object_type === objectType &&
      typeof value.id === "string" &&
      (id === undefined || value.id === id);
    let matches = catalogs.filter((value) => named(value, type));
    // У некоторых типов (event) сервер оставляет каталог без типа объекта.
    if (!matches.length) matches = catalogs.filter((value) => named(value, "", `${type}s`));
    return matches.length === 1 ? identifier(inputObject(matches[0]).id, "catalog") : undefined;
  }
  /**
   * Значения названных полей в строке каталога объекта. В `known` — имена, которые являются
   * полями каталога, есть у строки значение для них или нет.
   */
  private async catalogRow(
    type: string,
    url: string,
    id: string | undefined,
    names: readonly string[],
  ): Promise<{ values: Record<string, unknown>; known: Set<string> }> {
    const none = { values: {}, known: new Set<string>() };
    if (!names.length || id === undefined) return none;
    try {
      const catalog = await this.resolveCatalog(type, url);
      if (!catalog) return none;
      const shape = await this.schema.catalogShape({ catalog });
      const known = new Set(names.filter((name) => shape?.fields.has(name)));
      if (!known.size) return none;
      const response = await this.server.read("native.lds.xQuery", {
        query: `for $elem in ${catalog} where $elem/id = ${resolvePhysicalDocumentLocation(id).objectId} return $elem`,
        maxCount: 1,
        expectToReadAll: false,
      });
      const [item] = queryPage(response, 0, 1, [...known], false).items;
      const values = Object.fromEntries(
        Object.entries(withoutFalseOffset(item ?? {}) as object).filter(([name]) =>
          known.has(name),
        ),
      );
      return { values, known };
    } catch {
      return none;
    }
  }
  private async catalogHasId(catalog: string, id: string): Promise<boolean> {
    const lexicalId = resolvePhysicalDocumentLocation(id).objectId;
    const response = await this.server.read("native.lds.xQuery", {
      query: `for $elem in ${catalog} where $elem/id = ${lexicalId} return $elem`,
      maxCount: 2,
      expectToReadAll: false,
    });
    const data = cleanXmlValue(findXmlNode(response, "Data"));
    return (
      data !== null &&
      typeof data === "object" &&
      Object.values(data).some((value) => (Array.isArray(value) ? value.length > 0 : value !== ""))
    );
  }
  /**
   * Чего сервер не сохранит, отклоняется до записи: поле, которого нет у типа, выпадает из
   * сохранённого документа, как и значение поля, которое сервер вычисляет сам, а дата, которую
   * сервер не может прочитать, сохраняется другим значением. Ответ — поля, которые сервер
   * заполняет при сохранении сам, с полем, из которого их стоит менять, если оно угадывается.
   */
  private async requireFields(
    type: string,
    formUrl: string | undefined,
    entries: readonly {
      path: string;
      value: unknown;
      keys?: readonly { path: string; value: string }[];
    }[],
    givenShape?: DataShape,
  ): Promise<Map<string, string | undefined>> {
    const filled = new Map<string, string | undefined>();
    const shape =
      givenShape ?? (await this.schema.documentShape(type, formUrl).catch(() => undefined));
    if (!shape) return filled;
    const unknownSet = new Set<string>();
    const computedSet = new Set<string>();
    const wrongDates = new Set<string>();
    const topNames = new Set<string>();

    const checkPath = (path: string): boolean => {
      const parts = path.split(".");
      const top = parts[0]!;
      topNames.add(top);
      if (shape.fields.size && !shape.partial && !shape.fields.has(top)) {
        unknownSet.add(top);
        return false;
      }
      if (shape.computed?.has(top)) computedSet.add(top);
      for (let i = 1; i < parts.length; i++) {
        const parent = parts.slice(0, i).join(".");
        const current = `${parent}.${parts[i]!}`;
        if (shape.parents?.has(parent) && !shape.partial && !shape.types.has(current)) {
          unknownSet.add(current);
          return false;
        }
        if (shape.computed?.has(current)) computedSet.add(current);
      }
      return true;
    };

    const checkValue = (path: string, value: unknown): void => {
      if (!checkPath(path)) return;
      if (Array.isArray(value)) {
        for (const item of value) checkValue(path, item);
        return;
      }
      if (shape.types.get(path) === "date") {
        if (
          value !== null &&
          value !== undefined &&
          value !== "" &&
          (typeof value !== "string" || !isServerDate(value))
        )
          wrongDates.add(path);
        return;
      }
      if (value !== null && typeof value === "object") {
        for (const [childKey, childValue] of Object.entries(value))
          checkValue(`${path}.${childKey}`, childValue);
      }
    };

    for (const entry of entries) {
      if (entry.keys) for (const key of entry.keys) checkValue(key.path, key.value);
      checkValue(entry.path, entry.value);
    }

    const unknown = [...unknownSet];
    if (unknown.length) {
      // schema.get показывает и поля строки каталога (origin:"catalog"): в документе их нет.
      const topUnknown = unknown.filter((name) => !name.includes("."));
      const rows = topUnknown.length
        ? await this.schema.catalogShape({ type }).catch(() => undefined)
        : undefined;
      const rowOnly = topUnknown.filter((name) => rows?.fields.has(name));
      const near: string[] = [];
      for (const name of unknown) {
        const dot = name.lastIndexOf(".");
        if (dot === -1) {
          for (const field of shape.fields)
            if (!shape.computed?.has(field) && isSimilarName(field, name)) near.push(field);
        } else {
          const parent = name.slice(0, dot);
          const leaf = name.slice(dot + 1);
          const prefix = `${parent}.`;
          for (const candidate of shape.types.keys())
            if (
              !shape.computed?.has(candidate) &&
              candidate.startsWith(prefix) &&
              !candidate.slice(prefix.length).includes(".") &&
              isSimilarName(candidate.slice(prefix.length), leaf)
            )
              near.push(candidate);
        }
      }
      throw new HcmError(
        "UNKNOWN_FIELD",
        `У типа ${type} нет поля: ${unknown.join(", ")}.`,
        `${rowOnly.length ? `${rowOnly.join(", ")}: есть только в строке каталога, в документ не пишется. ` : ""}${similarHint(near)}Поля типа показывает schema.get.`,
        { fields: unknown },
      );
    }
    const computed = [...computedSet];
    if (computed.length)
      throw new HcmError(
        "INVALID_ARGUMENT",
        `${computed.join(", ")}: значение вычисляет сервер, записать его нельзя.`,
        "Менять нужно поля, из которых сервер его складывает. Вычисляемые поля в schema.get помечены computed:true.",
        { fields: computed },
      );
    const wrong = [...wrongDates];
    if (wrong.length)
      throw new HcmError(
        "INVALID_ARGUMENT",
        `${wrong.join(", ")}: дата записана не так, как её читает сервер.`,
        'Писать нужно "2026-12-05" или "2026-12-05T09:30:00". Время — местное время сервера: смещение в значении сервер не учитывает.',
        { fields: wrong },
      );
    // Копия названия хранится рядом со ссылкой: position_name — у position_id. Ссылка, которую
    // сервер тоже заполняет сам (position_parent_id), не советуется.
    for (const name of [...topNames].filter((name) => shape.serverFilled?.has(name))) {
      const source = name.replace(/_name$/, "_id");
      const usable =
        source !== name && shape.fields.has(source) && !shape.serverFilled?.has(source);
      filled.set(name, usable ? source : undefined);
    }
    return filled;
  }
  async create(
    args: Record<string, unknown>,
    out: WriteOutcome,
  ): Promise<CreatedObjectData | CreatePreviewData> {
    const type = identifier(args.type, "type");
    const data = inputObject(args.data, "data");
    if (data.id !== undefined)
      throw new HcmError(
        "IMMUTABLE_ID",
        "ID новому объекту выдаёт сервер: нужно убрать id из data.",
      );
    if (!Object.keys(data).length)
      throw new HcmError(
        "INVALID_ARGUMENT",
        "data: нет ни одного поля.",
        "Нужно передать поля нового объекта, например {name: '…'}; значения по умолчанию сервер подставит сам.",
      );
    XmlDocument.create(type, data).snapshot();
    if (args.formUrl === undefined) await this.schema.requireType(type);
    const formUrl =
      args.formUrl === undefined
        ? await this.schema.typeFormUrl(type)
        : requiredString(args.formUrl, "formUrl");
    const form = await this.schema.documentForm(formUrl);
    if (!Array.isArray(form.roots) || !form.roots.includes(type))
      throw new HcmError("FORM_TYPE_MISMATCH", "В форме нет запрошенного типа объекта.");
    const filled = await this.requireFields(
      type,
      formUrl,
      Object.entries(data).map(([path, value]) => ({ path, value })),
    );
    // На базу, которой нет, сервер выдаёт ID, а запись отвечает HTTP 500 с неясным исходом.
    const info = await this.server.applicationInfo().catch(() => undefined);
    const dbName = await this.resolveDbName(args.dbName, info);
    const databases = serverDatabases(info ?? {}).map((db) => db.id);
    if (databases.length && !databases.includes(dbName))
      throw new HcmError(
        "INVALID_ARGUMENT",
        `dbName: базы ${dbName} на сервере нет.`,
        `Базы сервера: ${databases.join(", ")}.`,
      );
    if (args.preview === true)
      return {
        preview: true,
        type,
        formUrl,
        dbName,
        ...(filled.size ? { serverFilled: [...filled.keys()] } : {}),
      };
    const mutationId = randomUUID();
    out.note({ mutationId });
    await this.journal({ mutationId, operation: "objects.create", stage: "allocating", type });
    // Исход вызова решает PutDoc: выделение ID документ ещё не создало.
    const allocated = await this.server.call(
      "native.lds.getNewObjectId",
      { dbName },
      new WriteOutcome(),
    );
    const location = resolvePhysicalDocumentLocation(
      scalar(findXmlNode(allocated, "ObjectID"), "ObjectID"),
      dbName,
    );
    out.note({ objectId: location.objectId, url: location.url });
    const snapshot = XmlDocument.create(
      type,
      { id: location.objectId, ...data },
      formUrl,
    ).snapshot();
    await this.journal({
      mutationId,
      operation: "objects.create",
      stage: "prepared",
      objectId: location.objectId,
    });
    await this.server.call(
      "native.lds.putDoc",
      { url: location.url, data: snapshot.xml, writeDocInfo: true, neverSaved: true },
      out,
    );
    const loaded = await this.load({ url: location.url, type });
    const result = loaded.document.snapshot();
    if (
      BigInt(requiredString(loaded.id, "ID при проверочном чтении")) !== BigInt(location.objectId)
    )
      throw new HcmError(
        "READ_BACK_MISMATCH",
        "При проверочном чтении ID созданного объекта не совпал с выданным.",
        undefined,
        { mutationId },
      );
    verifyFields(snapshot.data, result.data, form.fields, Object.keys(data));
    await this.journal({
      mutationId,
      operation: "objects.create",
      stage: "verified",
      objectId: location.objectId,
    });
    return {
      id: location.objectId,
      url: location.url,
      type,
      fingerprint: result.fingerprint,
      mutationId,
      mutationOutcome: "confirmed",
    };
  }
  async patch(
    args: Record<string, unknown>,
    out: WriteOutcome,
  ): Promise<PatchedObjectData | PatchPreviewData> {
    const patchArg = await resolvePatchWithFiles(args.patch, args.remove, args.patchFiles);
    const operations = patchInput(patchArg, args.remove, args.resave === true);
    const loaded = await this.load(args);
    const schemaReadsBefore = this.schema.serverReads;
    // Форма отличает целое поле, где 0x1F и 31 — один ID, от строкового, и проверяет имена и даты.
    const { type, formUrl } = loaded.document.form();
    const shape = await this.schema.documentShape(type, formUrl);
    const changes = loaded.document.patch(operations, shape.types.size ? shape.types : undefined);
    if (
      args.expectedFingerprint !== undefined &&
      args.expectedFingerprint !== changes.before.fingerprint
    )
      throw new HcmError(
        "CONFLICT",
        "Объект изменился после чтения: его fingerprint не равен expectedFingerprint.",
        "Прочитать объект заново и составить изменение по его текущему состоянию.",
      );
    // Проверяется и перед предпросмотром: он не должен обещать то, от чего запись откажется.
    const writtenEntries = changes.written.map(({ path, value }) => {
      const segments = patchSegments(path);
      const keys: { path: string; value: string }[] = [];
      for (let i = 0; i < segments.length; i++) {
        const key = segments[i]![3];
        if (key !== undefined)
          keys.push({
            path: `${segments
              .slice(0, i + 1)
              .map((part) => part[1]!)
              .join(".")}.${key}`,
            value: segments[i]![4]!,
          });
      }
      return { path: segments.map((part) => part[1]!).join("."), value, keys };
    });
    const filled = await this.requireFields(
      changes.before.type,
      changes.before.formUrl,
      writtenEntries,
      shape,
    );
    const noop = changes.before.fingerprint === changes.after.fingerprint;
    // Нечего менять — ничего не отправляется, если только вызывающий не просит сохранить документ
    // как есть: тогда сервер заново заполняет поля, которые вычисляет при сохранении документа.
    if (args.preview === true || (noop && args.resave !== true))
      return {
        preview: args.preview === true,
        noop: noop && args.resave !== true,
        changes: changes.changes,
        fingerprint: changes.before.fingerprint,
        ...(filled.size ? { serverFilled: [...filled.keys()] } : {}),
      };
    const form = await this.schema.documentForm(
      changes.before.formUrl ?? (await this.schema.typeFormUrl(changes.before.type)),
    );
    // Если во время подготовки формы читались с сервера, перепроверить документ прямо перед записью,
    // чтобы не затереть чужую правку за время сетевого чтения форм.
    if (this.schema.serverReads !== schemaReadsBefore) {
      const current = await this.load({ url: loaded.url });
      if (current.document.snapshot().fingerprint !== changes.before.fingerprint)
        throw new HcmError(
          "CONFLICT",
          "Объект изменился, пока готовилась запись.",
          "Прочитать объект заново и составить изменение по его текущему состоянию.",
        );
    }
    const branches = changes.changes.map((change) => patchSegments(change.path)[0]![1]!);
    const mutationId = randomUUID();
    await this.journal({
      mutationId,
      operation: "objects.patch",
      stage: "prepared",
      fingerprint: changes.before.fingerprint,
    });
    out.note({
      mutationId,
      url: loaded.url,
      ...(loaded.id === undefined ? {} : { objectId: loaded.id }),
    });
    await this.server.call(
      "native.lds.putDoc",
      { url: loaded.url, data: changes.after.xml, writeDocInfo: true },
      out,
    );
    const verified = await this.load({
      url: loaded.url,
      ...(args.id === undefined ? {} : { id: args.id }),
      ...(args.type === undefined ? {} : { type: args.type }),
    });
    const snapshot = verified.document.snapshot();
    try {
      verifyFields(changes.after.data, snapshot.data, form.fields, branches, changes.before.xml);
    } catch (error) {
      const fields = error instanceof HcmError ? error.details?.fields : undefined;
      const copies = Array.isArray(fields)
        ? [...filled.keys()].filter((name) => fields.includes(name))
        : [];
      if (!(error instanceof HcmError) || !copies.length) throw error;
      const sources = copies.flatMap((name) => {
        const source = filled.get(name);
        return source ? [`${source} вместо ${name}`] : [];
      });
      throw new HcmError(
        error.code,
        error.message,
        `${copies.join(", ")}: сервер заполняет при сохранении документа из связанного объекта. Менять нужно связанное поле${sources.length ? `: ${sources.join(", ")}` : ""}. Остальные поля запроса сохранены: заново объект не создавать.`,
        error.details,
      );
    }
    verifyRemovals(changes.after.data, snapshot.data, changes.changes, form.fields);
    await this.journal({
      mutationId,
      operation: "objects.patch",
      stage: "verified",
      fingerprint: snapshot.fingerprint,
    });
    // Поля вне правки, которые после сохранения отличаются, — собственная работа сервера.
    const serverChanged = Object.keys({ ...changes.after.data, ...snapshot.data }).filter(
      (key) =>
        key !== "doc_info" &&
        !branches.includes(key) &&
        !sameData(changes.after.data[key], snapshot.data[key], {
          fieldTypes: shape.types,
          path: key,
        }),
    );
    return {
      ...(verified.id === undefined ? {} : { id: verified.id }),
      type: snapshot.type,
      url: loaded.url,
      fingerprint: snapshot.fingerprint,
      changes: changes.changes,
      ...(serverChanged.length ? { serverChanged: serverChanged.slice(0, 20) } : {}),
      mutationId,
      mutationOutcome: "confirmed",
    };
  }
  async delete(args: Record<string, unknown>, out: WriteOutcome): Promise<DeletedObjectData> {
    if (args.permanent !== true)
      throw new HcmError(
        "DELETE_MODE_REQUIRED",
        "Объект удаляется безвозвратно: для этого нужен permanent:true.",
        "Корзины у этой операции нет.",
      );
    const explicitCatalog =
      args.catalog === undefined ? undefined : identifier(args.catalog, "catalog");
    const loaded = await this.load(args);
    const snapshot = loaded.document.snapshot();
    const objectId = requiredString(loaded.id, "ID объекта");
    const catalog = explicitCatalog ?? (await this.resolveCatalog(snapshot.type, loaded.url));
    if (catalog !== undefined && !(await this.catalogHasId(catalog, objectId)))
      throw new HcmError(
        "CATALOG_MISMATCH",
        "Объекта нет в каталоге, по которому проверяется удаление.",
        "Нужно указать каталог, в котором объект есть.",
      );
    const mutationId = randomUUID();
    await this.journal({ mutationId, operation: "objects.delete", stage: "prepared", objectId });
    out.note({ mutationId, objectId, url: loaded.url });
    await this.server.call("native.lds.deleteDoc", { url: loaded.url, strictDelete: true }, out);
    if (catalog !== undefined && (await this.catalogHasId(catalog, objectId))) {
      // Замечено на 2025.2.1470 и 2025.2.1535 с MS SQL; на 2025.1 и на PostgreSQL удаление проходит.
      const info = await readServerInfo(this.server).catch(() => undefined);
      throw new HcmError(
        "READ_BACK_MISMATCH",
        "После удаления объект всё ещё есть в каталоге.",
        info?.database === "mssql" && info.versionServer.startsWith("2025.2.")
          ? "Сервер 2025.2 с MS SQL не удаляет документы, пока после запуска или простоя не сохранён ни один документ. Сохранить любой документ (objects.patch с resave) и повторить удаление."
          : "Перед повтором удаления прочитать объект. Причину сервер пишет в лог spxml_unibridge.",
      );
    }
    await this.journal({
      mutationId,
      operation: "objects.delete",
      stage: catalog === undefined ? "acknowledged" : "verified-absence",
      objectId,
    });
    return {
      id: objectId,
      mutationId,
      mutationOutcome: "confirmed",
      verification: catalog === undefined ? "server" : "catalog",
      ...(catalog === undefined ? {} : { catalog }),
    };
  }
}
