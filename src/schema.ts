import { HcmError, boundedInteger, isSimilarName, requiredString, similarHint } from "./errors.js";
import { ArgumentError, WsHcmApiError } from "./protocol/error.js";
import { identifier } from "./query.js";
import { XmlDocument } from "./documents.js";
import {
  extractCatalogFields,
  extractDocumentForm,
  extractDocumentShape,
  extractFormFields,
  extractRowType,
  findFormRoot,
  formIncludeUrls,
  nodeAttr,
  nodeChildren,
  nodeName,
  parseForm,
  registerFormSamples,
  type DataShape,
  type FormNode,
} from "./schema-form.js";

/** Аргументы schema: тип или url и отбор полей. */
export interface SchemaInput {
  /** Тип объекта: collaborator, group…; вместо него можно url. */
  type?: string;
  /** Адрес формы вместо типа: x-local://…. */
  url?: string;
  /** Слова в пути, заголовке или каталоге ссылки, на любой глубине; все слова — в одном поле. */
  search?: string;
  /** Структура, чьи поля показать: access, custom_elems. */
  path?: string;
  /** Вложенные поля всех глубин одним списком, а не по уровню за вызов. */
  deep?: boolean;
  /** Только поля этого происхождения: own, inherited, custom, catalog. */
  origin?: ("own" | "inherited" | "custom" | "catalog")[];
  /** ID вида объекта: настраиваемые поля этого вида, когда у типа customFields "by kind". */
  kind?: string;
  /** methods — добавить методы формы. */
  include?: "methods"[];
  /** Язык заголовков: ru, en…; по умолчанию язык интерфейса сервера. */
  language?: string;
  /** Полей на странице, 1–1000; по умолчанию 80. */
  limit?: number;
  /** Сколько полей пропустить: nextCursor прошлой страницы. */
  cursor?: number;
}
/** Поле типа объекта. */
export interface SchemaField {
  /** Путь поля в документе: name, access.access_level. */
  path: string;
  /** Тип значения: string, integer, date, bool… element — структура. */
  type: string;
  /** own — своё поле типа, inherited:… — унаследованное, custom — настраиваемое, catalog — только в строке каталога. */
  origin: string;
  /** Имя настраиваемого поля. */
  name?: string;
  /** Заголовок на языке сервера. */
  title?: string;
  /** Каталог или список, ID элемента которого лежит в поле. */
  references?: string;
  /** Элемент повторяется: в данных всегда список. */
  multiple?: true;
  /** Поле обязательно. */
  required?: true;
  /** Поле-ключ элемента списка. */
  key?: string;
  /** Структура: сколько в ней полей; их показывает path. */
  children?: number;
  /** Допустимые значения настраиваемого поля. */
  values?: string[];
  /** Вкладка настраиваемого поля в форме. */
  sheet?: string;
  /** Поле есть в каталоге: по нему ищет query. */
  query?: true;
  /** Значение вычисляет сервер: записанное не сохраняется. */
  computed?: true;
}
/** Страница полей типа: ответ schema. */
export interface SchemaResult {
  /** Тип объекта. */
  type: string;
  /** Каталог типа, если есть. */
  catalog?: string;
  /** Адрес формы типа. */
  formUrl: string;
  /** С path: элемент, чьи поля перечислены — список ли он, какой у него ключ. */
  element?: SchemaField;
  /** Поля страницы. */
  fields: SchemaField[];
  /** Сколько полей подходит всего. */
  total: number;
  /** cursor следующей страницы; нет — страница последняя. */
  nextCursor?: number;
  /** Страница короче запрошенной: больше не умещается в один ответ. */
  cutBySize?: true;
  /** Пояснения: где хранится вид объекта, что не удалось прочитать. */
  notes: string[];
  /** С include:["methods"]: методы формы. */
  methods?: {
    /** Имя метода. */
    name: string;
    /** Имена параметров. */
    parameters: string[];
  }[];
}
/** Аргументы types. */
export interface SchemaTypesInput {
  /** Слова в типе, каталоге или заголовке. */
  search?: string;
  /** Строк на странице, 1–1000; по умолчанию 50. */
  limit?: number;
  /** Сколько строк пропустить: nextCursor прошлой страницы. */
  cursor?: number;
}
/** Страница типов объектов: ответ types. */
export interface SchemaTypesResult {
  /** Типы страницы, за ними — каталоги без своего типа объекта. */
  types: {
    /** Тип объекта; нет — строка каталога без своего типа объекта: документов у его строк нет. */
    type?: string;
    /** Каталог; у части типов каталога нет. */
    catalog?: string;
    /** Заголовок на языке сервера. */
    title?: string;
    /** Сколько настраиваемых полей у типа; "by kind" — они зависят от вида объекта (kind у schema). У типа без него документ с настраиваемыми полями не прочитан: об этом сказано в notes. */
    customFields?: number | "by kind";
  }[];
  /** Сколько строк подходит всего. */
  total: number;
  /** cursor следующей страницы; нет — страница последняя. */
  nextCursor?: number;
  /** Пояснения к списку. */
  notes?: string[];
}
type Data = Record<string, unknown>;
const list = (value: unknown): Data[] =>
  (Array.isArray(value) ? value : [value]).filter((v): v is Data => !!v && typeof v === "object");
const data = (value: unknown): Data => list(value)[0] ?? {};
/**
 * Базы сервера из сведений о приложении: имя и каталоги каждой; запись без имени пропускается.
 * @internal
 */
export function serverDatabases(info: Data): { id: string; catalogs: Data[] }[] {
  return list(info.databases).flatMap((db) =>
    typeof db.id === "string" ? [{ id: db.id, catalogs: list(db.catalogs) }] : [],
  );
}
const TITLE_CALL = /^(i18n\.t|ms_tools\.get_const)\s*\(\s*(['"])([^'"\\]*)\2\s*\)$/;
function parseTitleCall(
  value: string,
): readonly ["i18n.t" | "ms_tools.get_const", string] | undefined {
  const trimmed = value.trim();
  const inner = /^##([\s\S]*)##$/.exec(trimmed)?.[1]?.trim() ?? trimmed;
  const match = TITLE_CALL.exec(inner);
  return match ? [match[1] as "i18n.t" | "ms_tools.get_const", match[3]!] : undefined;
}
function resolveTitleCall(
  value: string,
  dictionary: Map<string, string>,
  translations?: Map<string, string>,
): string | undefined {
  const call = parseTitleCall(value);
  return call
    ? ((call[0] === "i18n.t" ? translations : dictionary)?.get(call[1]) ?? "")
    : undefined;
}
function hasI18nNodeTitle(nodes: readonly FormNode[]): boolean {
  return nodes.some(
    (node) =>
      parseTitleCall(nodeAttr(node, "TITLE"))?.[0] === "i18n.t" ||
      hasI18nNodeTitle(nodeChildren(node)),
  );
}
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const languages: Record<string, string> = {
  ru: "russian",
  en: "english",
  kk: "kazakh",
  uk: "ukrain",
  uz: "uzbek",
  hy: "armenian",
  bg: "bulgarian",
  tr: "turkish",
};
/** @internal */
export function languageFileUrl(id: unknown, language?: string): string {
  const folder =
    language === undefined ? (languages[text(id)] ?? "russian") : (languages[language] ?? language);
  return `x-local://lngs/${identifier(folder, "language")}/const.xml`;
}
const folded = (value: string): string => value.toLowerCase().replaceAll("ё", "е");
/**
 * Заголовки ищутся по словам, которые вводит человек, в любом порядке. Русское слово берётся без
 * падежного окончания: «должность» находит «Название должности»; четыре буквы остаются всегда.
 */
const matches = (search: string | undefined, values: (string | undefined)[]): boolean => {
  if (search === undefined) return true;
  const where = values.map((value) => folded(value ?? ""));
  return folded(search)
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => {
      const stem = word.replace(
        /(?<=[а-я]{4})(?:ами|ями|ого|его|ому|ему|ов|ев|ам|ям|ах|ях|ом|ем|ых|их|ым|им|[аеиоуыэюяьй]{1,2})$/,
        "",
      );
      return where.some((value) => value.includes(stem));
    });
};
const nothingFound = (where: string, examples: string, search = "", one = "поле"): string =>
  `Ничего не найдено: search ищет слова ${where}.${/\S\s+\S/.test(search) ? ` Все слова должны быть в одном ${one}: искать нужно по одному слову.` : ""} Можно попробовать слово из заголовка на языке сервера, часть имени латиницей (${examples}) или вызов без search.`;
const pageSize = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));
const usualFormUrl = (type: string): string => `x-local://wtv/wtv_${type}.xmd`;
const udtDocumentFormUrl = (type: string): string => `x-local://udt/udt_${type}.xmd`;
const isUdtForm = (value: unknown): boolean => text(value).startsWith("x-local://udt/");
const customUnreadable =
  "Документ с настраиваемыми полями прочитать не удалось: настраиваемых полей в ответе нет.";
/** Отказ чтения формы из-за её отсутствия на сервере, а не потеря связи, отказ доступа или битый XML. */
function isFormMissingError(error: unknown): boolean {
  if (error instanceof WsHcmApiError) return error.status === 500 || error.status === 404;
  return !(error instanceof HcmError) && !(error instanceof ArgumentError);
}
type Timed<V> = { expires: number; value: Promise<V> };
/** Чтение из кэша с TTL: отказ не запоминается, и следующий вызов читает заново. */
function remembered<V>(
  cache: Map<string, Timed<V>>,
  key: string,
  ttlMs: number,
  now: () => number,
  read: () => Promise<V>,
): Promise<V> {
  const cached = cache.get(key);
  if (cached && cached.expires > now()) return cached.value;
  const reading = read();
  cache.set(key, { expires: now() + ttlMs, value: reading });
  reading.catch(() => {
    if (cache.get(key)?.value === reading) cache.delete(key);
  });
  return reading;
}

/**
 * Читает живые метаданные через фиксированные операции чтения runtime; все кэши — в памяти.
 * @internal
 */
export class SchemaReader {
  private static readonly TTL_MS = 60_000;
  private forms = new Map<string, Timed<FormNode[]>>();
  private shapes = new Map<string, Timed<DataShape>>();
  private dictionaries = new Map<string, Timed<Map<string, string>>>();
  private documents = new Map<string, Timed<Data>>();
  private customTypeTitles = new Map<string, Timed<Map<string, string>>>();
  /** Найденный адрес формы по имени типа или каталога; ненайденный следующий вызов ищет заново. */
  private formUrls = new Map<string, { expires: number; value: string }>();
  private fetches = 0;
  constructor(
    private applicationInfo: () => Promise<Data>,
    private readForm: (url: string) => Promise<string>,
    private readDocument: (url: string) => Promise<Data>,
    private readonly ttlMs = SchemaReader.TTL_MS,
    private readonly now: () => number = Date.now,
    private readDocTypeTitles: () => Promise<Map<string, string>> = async () => new Map(),
  ) {}
  /** Сколько раз формы или общие документы запрашивались у сервера мимо кэша. */
  get serverReads(): number {
    return this.fetches;
  }
  private fetchForm(url: string): Promise<string> {
    this.fetches++;
    return this.readForm(url);
  }
  private fetchDocument(url: string): Promise<Data> {
    this.fetches++;
    return this.readDocument(url);
  }
  /** Сбросить кэши форм, структур, словарей и общих документов. */
  invalidate(): void {
    this.forms.clear();
    this.shapes.clear();
    this.dictionaries.clear();
    this.documents.clear();
    this.customTypeTitles.clear();
    this.formUrls.clear();
  }
  /** Сбросить кэш общих документов (common, custom_templates) после записи объекта. */
  invalidateDocuments(): void {
    this.documents.clear();
    this.customTypeTitles.clear();
  }
  private cached<V>(cache: Map<string, Timed<V>>, key: string, read: () => Promise<V>): Promise<V> {
    return remembered(cache, key, this.ttlMs, this.now, read);
  }
  private knownFormUrl(key: string): string | undefined {
    const cached = this.formUrls.get(key);
    return cached && cached.expires > this.now() ? cached.value : undefined;
  }
  private rememberFormUrl(key: string, url: string): void {
    this.formUrls.set(key, { expires: this.now() + this.ttlMs, value: url });
  }
  private form(url: string): Promise<FormNode[]> {
    return this.cached(this.forms, url, () => this.fetchForm(url).then(parseForm));
  }
  /**
   * Типы полей для проверки после записи. Базовый тип отдаёт свои поля тому месту, которое его
   * называет: без них логическое true, отправленное серверу, не равнялось бы хранимому им 1.
   */
  async documentForm(url: string): Promise<{ roots: string[]; fields: unknown[] }> {
    const samples = new Map<string, FormNode>();
    return extractDocumentForm(await this.samples(url, samples), samples);
  }
  private shared(info: Data, id: string): Promise<Data> {
    const url = text(list(info.shared_docs).find((item) => item.id === id)?.url);
    if (!url)
      return Promise.reject(
        new HcmError("SCHEMA_METADATA", `Сервер не сообщил адрес общего документа ${id}.`),
      );
    return id === "common"
      ? this.fetchForm(url).then((source) => XmlDocument.parse(source).snapshot().data)
      : this.fetchDocument(url);
  }
  private commonData(info: Data): Promise<Data> {
    return this.cached(this.documents, "common", () => this.shared(info, "common"));
  }
  /** Типы объектов, которые объявляет сервер; пустой список, если объявление не читается. */
  private async declaredTypes(info: Data): Promise<Data[]> {
    const common = await this.commonData(info).catch((): Data => ({}));
    return list(data(common.exchange_object_types).exchange_object_type);
  }
  private customData(info: Data): Promise<Data> {
    return this.cached(this.documents, "custom_templates", () =>
      this.shared(info, "custom_templates"),
    );
  }
  private language(info: Data, language: string | undefined): Promise<Map<string, string>> {
    const url = languageFileUrl(info.ui_lang_id, language);
    return this.cached(this.dictionaries, url, async () => {
      const value = await this.fetchDocument(url);
      return new Map(
        list(data(value.items).item ?? value.item).map((item) => [text(item.id), text(item.val)]),
      );
    });
  }
  private unknownType(
    info: Data,
    type: string,
    declared: Data[] = [],
    excludeSelfRow = false,
  ): HcmError | undefined {
    const catalogs = this.catalogs(info);
    const types = [
      ...catalogs.map((item) => text(item.object_type)),
      ...declared.map((item) => text(item.name)),
    ].filter(Boolean);
    if (types.includes(type)) return undefined;
    // Тип каталога с этим именем — первым: похожих каталогов на сервере бывает больше пяти.
    const near = [
      ...catalogs.filter((item) => item.id === type),
      ...catalogs.filter((item) => isSimilarName(text(item.id), type)),
    ]
      .map((item) => text(item.object_type))
      .concat(types.filter((item) => isSimilarName(item, type)));
    const rows = catalogs
      .filter(
        (item) =>
          !text(item.object_type) &&
          (!excludeSelfRow || text(item.id) !== type) &&
          text(item.id).startsWith(type),
      )
      .map((item) => text(item.id))
      .slice(0, 3);
    return new HcmError(
      "UNKNOWN_TYPE",
      `На сервере нет типа объекта ${type}.`,
      `${similarHint(near)}${rows.length ? `Каталог без своего типа объекта: ${rows.join(", ")} — его поля показывает схема по имени каталога. ` : ""}Типы объектов показывает schema.types.`,
    );
  }
  /**
   * Имя, не являющееся типом объекта, отклоняется до записи. Проверке нужны списки сервера:
   * если их не прочитать, имя оставляется серверу.
   */
  async requireType(type: string): Promise<void> {
    const info = await this.applicationInfo().catch(() => undefined);
    if (!info) return;
    const catalogs = this.catalogs(info);
    if (catalogs.some((item) => item.object_type === type)) return;
    const declared = await this.declaredTypes(info);
    if (declared.some((item) => item.name === type)) return;
    if (declared.length || catalogs.some((item) => item.id === type))
      throw this.unknownType(info, type, declared);
  }
  /**
   * Являются ли строки этого типа документами. Строки других каталогов (group_collaborators)
   * строит сервер, документа у них нет; если не определить, ответ — да.
   */
  private async hasDocuments(info: Data, type: string): Promise<boolean> {
    if (this.catalogs(info).some((item) => item.object_type === type)) return true;
    const declared = await this.declaredTypes(info);
    return !declared.length || declared.some((item) => item.name === type);
  }
  /**
   * Каталоги по базам, основная — первой: каталоги user_data и ещё нескольких типов лежат в базе
   * trash. Тип объекта сервер называет только у части каталогов. Рядом он перечисляет общие
   * списки (common.…): это не каталоги, и они пропускаются.
   */
  private databases(info: Data): Data[][] {
    const databases = serverDatabases(info);
    const main = databases.find((db) => db.id === info.default_db_name) ?? databases[0];
    return (main ? [main, ...databases.filter((db) => db !== main)] : []).map((db) =>
      db.catalogs.filter((item) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(text(item.id))),
    );
  }
  private catalogs(info: Data): Data[] {
    return this.databases(info).flat();
  }
  /** Каталоги с типом объекта; каталоги типа берутся из первой базы, где они есть. */
  private typedCatalogs(info: Data): Data[] {
    const seen = new Set<unknown>();
    return this.databases(info).flatMap((catalogs) => {
      const own = catalogs.filter((item) => text(item.object_type) && !seen.has(item.object_type));
      for (const item of own) seen.add(item.object_type);
      return own;
    });
  }
  private catalog(info: Data, id: string): Data | undefined {
    return this.catalogs(info).find((item) => item.id === id);
  }
  /** Тип строк каталога: названный сервером или, если нет, по форме каталога. */
  private async rowType(catalog: Data): Promise<string> {
    const named = text(catalog.object_type);
    if (named || !text(catalog.form_url)) return named;
    return extractRowType(await this.form(text(catalog.form_url)), text(catalog.id));
  }
  /**
   * Каталоги, строки которых — объекты этого типа. У некоторых типов (event) сервер оставляет
   * каталог без имени: тогда засчитывается каталог, названный по типу, если форма согласна.
   */
  private async catalogsOf(info: Data, type: string): Promise<Data[]> {
    const named = this.typedCatalogs(info).filter((item) => item.object_type === type);
    if (named.length || !type) return named;
    const plural = this.catalogs(info).find(
      (item) => item.id === `${type}s` && !text(item.object_type),
    );
    return plural && (await this.rowType(plural).catch(() => "")) === type
      ? [{ ...plural, object_type: type }]
      : [];
  }
  private async context(language?: string): Promise<{
    info: Data;
    /** Нет — документ с настраиваемыми полями не прочитан, примечание об этом в notes. */
    custom?: Data;
    dictionary: Map<string, string>;
    /** Есть — файл языка не прочитан; то же примечание и в notes. */
    unreadLanguage?: string;
    notes: string[];
  }> {
    const info = await this.applicationInfo();
    const notes: string[] = [];
    let unreadLanguage: string | undefined;
    const dictionary = await this.language(info, language).catch(() => {
      unreadLanguage = `Файл языка ${languageFileUrl(info.ui_lang_id, language)} прочитать не удалось: заголовков из него в ответе нет.`;
      notes.push(unreadLanguage);
      return new Map<string, string>();
    });
    const custom = await this.customData(info).catch(() => {
      notes.push(customUnreadable);
      return undefined;
    });
    return {
      info,
      dictionary,
      ...(custom ? { custom } : {}),
      ...(unreadLanguage ? { unreadLanguage } : {}),
      notes,
    };
  }
  private title(
    value: string,
    dictionary: Map<string, string>,
    translations?: Map<string, string>,
  ): string {
    if (value.startsWith("const=")) return dictionary.get(value.slice(6)) ?? "";
    const resolved = resolveTitleCall(value, dictionary, translations);
    if (resolved !== undefined) return resolved;
    return /^##(['"])([\s\S]*)\1##$/.exec(value)?.[2] ?? value;
  }
  private typeTranslations(info: Data, language?: string): Promise<Map<string, string>> {
    const langCode =
      language === undefined
        ? (info.ui_lang_id ?? "ru")
        : (Object.entries(languages).find(([, folder]) => folder === language)?.[0] ?? language);
    const url = `x-local://i18n/common/${identifier(langCode, language === undefined ? "ui_lang_id" : "language")}/const.json`;
    return this.cached(this.dictionaries, url, async () => {
      const source = await this.fetchForm(url);
      return new Map(
        Object.entries(data(JSON.parse(source))).map(([key, value]) => [key, text(value)]),
      );
    }).catch(() => new Map<string, string>());
  }
  private typeTitle(
    definition: Data,
    dictionary: Map<string, string>,
    translations: Map<string, string>,
  ): string {
    const expression = text(definition.title).trim();
    const resolved = resolveTitleCall(expression, dictionary, translations);
    if (resolved !== undefined) return resolved;
    const literal = /^'([^'\\]*)'$/.exec(expression);
    if (literal) return literal[1]!;
    const constant = text(definition.web_const);
    return constant
      ? this.title(constant.startsWith("const=") ? constant : `const=${constant}`, dictionary)
      : "";
  }
  private async samples(
    url: string,
    samples: Map<string, FormNode>,
    visited = new Set<string>(),
  ): Promise<FormNode[]> {
    if (visited.has(url)) return [];
    if (visited.size >= 64)
      throw new HcmError("FORM_DEPTH_LIMIT", "Форма подключает больше 64 других форм.");
    visited.add(url);
    const nodes = await this.form(url);
    for (const targetUrl of formIncludeUrls(nodes, url))
      await this.samples(targetUrl, samples, visited);
    registerFormSamples(nodes, samples);
    return nodes;
  }
  /** Поля одной строки каталога по пути, прочитанные из формы каталога. */
  private async catalogFields(
    catalog: Data | undefined,
    type: string,
    samples: Map<string, FormNode>,
  ): Promise<Map<string, FormNode>> {
    if (!catalog || !text(catalog.form_url)) return new Map();
    const catalogRoots = await this.samples(text(catalog.form_url), samples);
    return extractCatalogFields(catalogRoots, text(catalog.id), type, samples);
  }
  /**
   * Адрес формы документа типа: для пользовательского типа (`doc_type`) — `x-local://udt/udt_<тип>.xmd`
   * по каталогу из сведений о приложении; иначе обычный `wtv/wtv_<тип>.xmd`, а если его нет —
   * адрес из общего документа `common` (формы типов тестирования лежат вне `x-local://wtv`).
   */
  async typeFormUrl(type: string): Promise<string> {
    const known = this.knownFormUrl(type);
    if (known) return known;
    const info = await this.applicationInfo().catch(() => undefined);
    if (info) {
      if (
        this.typedCatalogs(info).some(
          (item) => item.object_type === type && isUdtForm(item.form_url),
        )
      ) {
        const url = udtDocumentFormUrl(type);
        this.rememberFormUrl(type, url);
        return url;
      }
      const udtCatalog = this.catalog(info, type);
      if (udtCatalog && isUdtForm(udtCatalog.form_url)) {
        const url = text(udtCatalog.form_url);
        this.rememberFormUrl(type, url);
        return url;
      }
    }
    const usual = usualFormUrl(type);
    let url = usual;
    try {
      await this.form(usual);
    } catch (error) {
      if (!isFormMissingError(error)) throw error;
      const declared = info ? await this.declaredTypes(info) : [];
      url = text(declared.find((item) => item.name === type)?.form_url);
      if (!url) throw error;
    }
    this.rememberFormUrl(type, url);
    return url;
  }
  /** Структура документа одного типа с унаследованными полями; читается один раз на форму. */
  async documentShape(type: string, url?: string): Promise<DataShape> {
    const formUrl = url ?? (await this.typeFormUrl(type));
    return this.cached(this.shapes, `${formUrl}#${type}`, async () => {
      const samples = new Map<string, FormNode>();
      const roots = await this.samples(formUrl, samples);
      return extractDocumentShape(roots, type, samples);
    });
  }
  /** Структура одной строки каталога; каталог назван или находится по типу объекта его строк. */
  async catalogShape(selector: {
    catalog?: string;
    type?: string;
  }): Promise<DataShape | undefined> {
    const info = await this.applicationInfo();
    const catalogs =
      selector.catalog === undefined
        ? await this.catalogsOf(info, selector.type ?? "")
        : [this.catalog(info, selector.catalog)].filter((item) => item !== undefined);
    if (catalogs.length !== 1) return undefined;
    const catalog = catalogs[0]!;
    return this.cached(this.shapes, `catalog#${text(catalog.id)}`, async () => {
      const known = await this.catalogFields(catalog, await this.rowType(catalog), new Map());
      const shape: DataShape = {
        fields: new Set(),
        repeated: new Set(),
        types: new Map(),
      };
      for (const [path, node] of known) {
        if (!path.includes(".")) shape.fields.add(path);
        shape.types.set(path, nodeAttr(node, "TYPE"));
        if (nodeAttr(node, "MULTIPLE") === "1") shape.repeated.add(path);
      }
      return shape;
    });
  }
  /**
   * Сервер отвечает на отклонённый запрос к каталогу голым HTTP 500. После такого отказа здесь
   * называется обычная причина: каталога не существует или поля нет в каталоге.
   */
  async explainQuery(catalogId: string, fields: readonly string[]): Promise<HcmError | undefined> {
    const info = await this.applicationInfo();
    const catalog = this.catalog(info, catalogId);
    if (!catalog) {
      const near = [
        ...(await this.catalogsOf(info, catalogId)),
        ...this.catalogs(info).filter(
          (item) =>
            isSimilarName(text(item.id), catalogId) ||
            isSimilarName(text(item.object_type), catalogId),
        ),
      ].map((item) => text(item.id));
      return new HcmError(
        "UNKNOWN_CATALOG",
        `На сервере нет каталога ${catalogId}.`,
        `${similarHint(near)}Каталоги и их типы объектов показывает schema.types.`,
      );
    }
    if (!fields.length) return undefined;
    const type = await this.rowType(catalog);
    const known = await this.catalogFields(catalog, type, new Map());
    const unknown = fields.filter((field) => !known.has(field));
    if (!known.size || !unknown.length) return undefined;
    // Имена, которые в каталоге есть: нужное поле часто среди них под другим именем.
    const names = [...known.keys()].filter((name) => !name.includes("."));
    const listed = `${names.slice(0, 30).join(", ")}${names.length > 30 ? `… (всего ${names.length})` : ""}`;
    return new HcmError(
      "UNKNOWN_CATALOG_FIELD",
      `В каталоге ${catalogId} нет поля: ${unknown.join(", ")}.`,
      (await this.hasDocuments(info, type))
        ? `Поиск идёт по строкам каталога, не по документам: в schema.get для типа ${type} поля каталога отмечены query:true, остальные поля документа читает objects.get. Поля каталога: ${listed}.`
        : `Поля каталога: ${listed}; подробнее — schema.get по имени каталога ${catalogId}.`,
      { fields: unknown },
    );
  }
  async get(input: SchemaInput, pageBytes = 16 * 1024): Promise<SchemaResult> {
    const limit = boundedInteger(input.limit, 80, 1000, "limit");
    const cursor = boundedInteger(input.cursor, 0, Number.MAX_SAFE_INTEGER, "cursor");
    const requestedType = input.type === undefined ? undefined : identifier(input.type, "type");
    const byType = input.url === undefined ? requiredString(requestedType, "type") : undefined;
    let formUrl = byType === undefined ? requiredString(input.url, "url") : usualFormUrl(byType);
    const { info, custom, dictionary, notes } = await this.context(input.language);
    try {
      if (byType !== undefined) formUrl = await this.typeFormUrl(byType);
      await this.form(formUrl);
    } catch (error) {
      if (byType === undefined || !isFormMissingError(error)) throw error;
      // Имя каталога: его форма — форма строк каталога.
      const declared = await this.declaredTypes(info);
      const alternative = text(this.catalog(info, byType)?.form_url);
      if (!alternative || alternative === formUrl) {
        throw this.unknownType(info, byType, declared, true) ?? error;
      }
      formUrl = alternative;
      try {
        await this.form(formUrl);
      } catch (altError) {
        if (!isFormMissingError(altError)) throw altError;
        throw this.unknownType(info, byType, declared, true) ?? altError;
      }
      // Имя каталога, а не типа: обычный адрес для него больше не читается.
      if (this.unknownType(info, byType, declared)) this.rememberFormUrl(byType, formUrl);
    }
    const samples = new Map<string, FormNode>();
    const roots = await this.samples(formUrl, samples);
    const root = findFormRoot(roots, requestedType);
    if (!root)
      throw new HcmError(
        "FORM_TYPE_MISMATCH",
        "Тип объекта в форме не определён: запрошенного типа в ней нет, или типов несколько, а type не задан.",
      );
    const type = nodeName(root);
    const catalog = (await this.catalogsOf(info, type))[0];
    const mistaken = requestedType === undefined ? undefined : this.catalog(info, requestedType);
    const rows = mistaken ? await this.rowType(mistaken).catch(() => "") : "";
    const byCatalog = !!rows && rows !== requestedType;
    // У строк, которые не документы, нет типа, чтобы спросить о нём взамен: показываются их поля.
    const rowsOnly = byCatalog && !(await this.hasDocuments(info, rows));
    if (byCatalog)
      notes.push(
        rowsOnly
          ? `${requestedType} — каталог без своего типа объекта: документов у его строк нет. Поля строки — под ${rows}; в условиях и fields поиска их пишут без этой приставки.`
          : `${requestedType} — имя каталога; поля его объектов показывает тип ${rows}, поля строки каталога — path:"${rows}".`,
      );
    const query = await this.catalogFields(catalog, type, samples);
    let translations = hasI18nNodeTitle([
      ...new Set([root, ...samples.values(), ...query.values()]),
    ])
      ? await this.typeTranslations(info, input.language)
      : undefined;
    const { fields, methods } = extractFormFields(
      root,
      samples,
      query,
      (raw) => this.title(raw, dictionary, translations),
      notes,
    );
    // Поля строки каталога, запрошенного по имени, — то, по чему идёт поиск.
    if (byCatalog)
      for (const key of (await this.catalogFields(mistaken, rows, samples)).keys()) {
        const field = fields.get(`${rows}.${key}`);
        if (field) field.query = true;
      }
    // У строки каталога есть и поля, которых нет у документа; по ним можно искать, но не писать.
    for (const [path, node] of query) {
      if (path.includes(".") || fields.has(path) || methods.has(path)) continue;
      const property = nodeAttr(node, "PROPERTY") === "1";
      const title = this.title(nodeAttr(node, "TITLE"), dictionary, translations);
      fields.set(path, {
        path,
        type: nodeAttr(node, "TYPE") || "string",
        origin: "catalog",
        ...(title ? { title } : {}),
        ...(nodeAttr(node, "FOREIGN-ARRAY") ? { references: nodeAttr(node, "FOREIGN-ARRAY") } : {}),
        ...(nodeAttr(node, "MULTIPLE") === "1" ? { multiple: true } : {}),
        ...(property ? { computed: true } : { query: true }),
      });
    }
    const childCounts = new Map<string, number>();
    for (const path of fields.keys()) {
      const dot = path.lastIndexOf(".");
      if (dot > 0) {
        const parent = path.slice(0, dot);
        childCounts.set(parent, (childCounts.get(parent) ?? 0) + 1);
      }
    }
    for (const [path, count] of childCounts) {
      const parent = fields.get(path);
      if (parent) parent.children = count;
    }
    const template = data(custom?.[type]);
    const templateField = text(template.template_field);
    const templates = [template];
    if (templateField) {
      if (input.kind === undefined)
        notes.push(
          `Вид объекта хранится в поле ${templateField}_id: его значение передаётся в kind, чтобы увидеть настраиваемые поля этого вида.`,
        );
      else {
        const kind = list(data(data(custom?.[templateField]).items).item).find(
          (item) => text(item.id) === input.kind,
        );
        if (kind) templates.push(kind);
        else notes.push(`Вида ${input.kind} нет в списке ${templateField}.`);
      }
    }
    if (
      !translations &&
      templates.some((item) =>
        [...list(data(item.fields).field), ...list(data(item.sheets).sheet)].some(
          (entry) => parseTitleCall(text(entry.title))?.[0] === "i18n.t",
        ),
      )
    )
      translations = await this.typeTranslations(info, input.language);
    for (const template of templates) {
      const sheets = new Map(
        list(data(template.sheets).sheet).map((sheet) => [text(sheet.id), text(sheet.title)]),
      );
      for (const item of list(data(template.fields).field)) {
        const name = text(item.name);
        if (!name) continue;
        const field: SchemaField = {
          path: `custom_elems.custom_elem[name=${name}].value`,
          name,
          type: text(item.type) || "string",
          origin: "custom",
        };
        const title = this.title(text(item.title), dictionary, translations);
        const values = list(data(item.entries).entry)
          .map((entry) => text(entry.value))
          .filter(Boolean);
        const sheet = sheets.get(text(item.sheet_id));
        if (title) field.title = title;
        if (item.is_required === "1" || item.is_required === "true" || item.is_required === true)
          field.required = true;
        if (text(item.catalog)) field.references = text(item.catalog);
        if (values.length) field.values = values;
        const sheetTitle = sheet && this.title(sheet, dictionary, translations);
        if (sheetTitle) field.sheet = sheetTitle;
        fields.set(field.path, field);
      }
    }
    const search = input.search?.trim() ? input.search : undefined;
    // Форма такого каталога — один список строк: строка раскрывается сразу, иначе верхний
    // уровень был бы единственным свёрнутым полем.
    const path =
      input.path ?? (rowsOnly && search === undefined && fields.has(rows) ? rows : undefined);
    const selected = [...fields.values()].filter(
      (field) =>
        (!input.origin ||
          input.origin.includes(
            field.origin.split(":")[0] as "own" | "inherited" | "custom" | "catalog",
          )) &&
        (path !== undefined
          ? field.path.startsWith(`${path}.`) &&
            (input.deep || search !== undefined || !field.path.slice(path.length + 1).includes("."))
          : input.deep ||
            search !== undefined ||
            field.origin === "custom" ||
            !field.path.includes(".")) &&
        matches(search, [field.path, field.name, field.title, field.references]),
    );
    const element = path === undefined ? undefined : fields.get(path);
    if (path !== undefined && !element)
      notes.push(`Поля ${path} в типе ${type} нет: путь ищет search.`);
    const found = input.include?.includes("methods")
      ? [...methods.values()].filter((method) => matches(search, [method.name]))
      : undefined;
    if (search !== undefined && !selected.length && !found?.length)
      notes.push(
        nothingFound(
          "в пути, заголовке поля и имени каталога, на который оно ссылается",
          "hire, mail",
          search,
          "поле",
        ),
      );
    const result: SchemaResult = {
      type,
      ...(catalog ? { catalog: text(catalog.id) } : {}),
      formUrl,
      ...(element ? { element } : {}),
      fields: [],
      total: selected.length,
      notes,
    };
    if (found) result.methods = found;
    const limitBytes = Math.max(256, pageBytes);
    const baseBytes = pageSize(result);
    let fieldsBytes = 0;
    for (const field of selected.slice(cursor, cursor + limit)) {
      const itemBytes = pageSize(field);
      const nextLen = result.fields.length + 1;
      const nextCursor = cursor + nextLen;
      const sep = result.fields.length > 0 ? 1 : 0;
      const cursorOverhead =
        nextCursor < selected.length ? Buffer.byteLength(`,"nextCursor":${nextCursor}`) : 0;
      // Оставляется место под отметку страницы, обрезанной по размеру.
      const cutOverhead = nextCursor < selected.length && nextLen < limit ? 17 : 0;
      if (baseBytes + fieldsBytes + sep + itemBytes + cursorOverhead + cutOverhead > limitBytes) {
        break;
      }
      result.fields.push(field);
      fieldsBytes += sep + itemBytes;
    }
    if (cursor + result.fields.length < selected.length) {
      result.nextCursor = cursor + result.fields.length;
      if (result.fields.length < limit) result.cutBySize = true;
    }
    if (
      pageSize(result) > limitBytes ||
      (!result.fields.length && cursor < selected.length && limit > 0)
    )
      throw new HcmError(
        "SCHEMA_PAGE_LIMIT",
        "Одно поле или методы формы не помещаются на страницу схемы: выборку нужно сузить.",
      );
    return result;
  }
  async types(input: SchemaTypesInput = {}): Promise<SchemaTypesResult> {
    const limit = boundedInteger(input.limit, 50, 1000, "limit");
    const cursor = boundedInteger(input.cursor, 0, Number.MAX_SAFE_INTEGER, "cursor");
    const { info, custom, dictionary, unreadLanguage, notes: unread } = await this.context();
    const translations = await this.typeTranslations(info);
    const common = await this.commonData(info);
    const definitions = list(data(common.exchange_object_types).exchange_object_type);
    const named = this.typedCatalogs(info);
    const hasUdt = named.some((item) => isUdtForm(item.form_url));
    const docTypeTitles = hasUdt
      ? await this.cached(this.customTypeTitles, "doc_types", () => this.readDocTypeTitles()).catch(
          () => new Map<string, string>(),
        )
      : new Map<string, string>();
    // Типы, которые сервер объявляет без названия их каталога (event), идут после остальных.
    const unnamed: Data[] = [];
    for (const definition of definitions) {
      const type = text(definition.name);
      if (!type || named.some((item) => item.object_type === type)) continue;
      unnamed.push((await this.catalogsOf(info, type))[0] ?? { object_type: type });
    }
    const all = [...named, ...unnamed].map((catalog) => {
      const type = text(catalog.object_type);
      const definition = definitions.find((item) => item.name === type);
      const title =
        this.typeTitle(definition ?? {}, dictionary, translations) ||
        (isUdtForm(catalog.form_url) ? (docTypeTitles.get(type) ?? "") : "");
      const template = data(custom?.[type]);
      return {
        type,
        ...(text(catalog.id) ? { catalog: text(catalog.id) } : {}),
        ...(title ? { title } : {}),
        ...(custom && {
          customFields: text(template.template_field)
            ? ("by kind" as const)
            : list(data(template.fields).field).length,
        }),
      };
    });
    const search = input.search?.trim() ? input.search : undefined;
    const types = all.filter((item) => matches(search, [item.type, item.catalog, item.title]));
    // Каталоги, строки которых не объекты, идут за типами. Заголовка у них сервер не даёт; найденный
    // по заголовку тип приводит и каталоги, названные по нему (group → group_collaborators).
    const listed = new Set(all.map((item) => item.catalog));
    const untyped = this.catalogs(info)
      .filter((item) => !text(item.object_type))
      .map((item) => text(item.id))
      .filter(
        (id) =>
          !listed.has(id) &&
          (matches(search, [id]) ||
            (types.length <= 20 && types.some((item) => id.startsWith(`${item.type}_`)))),
      );
    const rows = [...types, ...untyped.map((catalog) => ({ catalog }))];
    const page = rows.slice(cursor, cursor + limit);
    // Файл языка и настраиваемые поля касаются только строк с типом. Если поиск не нашёл ни одного
    // типа, тип мог не найтись по заголовку из непрочитанного файла языка.
    const searchNote = search !== undefined && !types.length ? unreadLanguage : undefined;
    const notes = [
      ...(page.some((item) => "type" in item) ? unread : searchNote ? [searchNote] : []),
      ...(page.some((item) => !("type" in item))
        ? [
            "Строка без type — каталог без своего типа объекта: документов у его строк нет, искать в нём можно, поля строки показывает схема по имени каталога.",
          ]
        : []),
      ...(search !== undefined && !rows.length
        ? [
            nothingFound(
              "в имени типа, имени каталога и заголовке",
              "collab, group",
              search,
              "типе",
            ),
          ]
        : []),
    ];
    return {
      types: page,
      total: rows.length,
      ...(cursor + limit < rows.length ? { nextCursor: cursor + limit } : {}),
      ...(notes.length ? { notes } : {}),
    };
  }
}
