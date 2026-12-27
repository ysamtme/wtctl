import { createHash } from "node:crypto";
import { HcmError, inputObject, boundedInteger, requiredString } from "./errors.js";
import { currentRequestSignal, sleepAbortable, type ServerPort } from "./hcm-server.js";
import { parseXml } from "./protocol/xml.js";
import { rpcArgument } from "./server-value.js";
import { WsHcmApiError, attachCleanupError, isTransportFailure } from "./protocol/error.js";

/** @internal */
export type LogGateway = Pick<ServerPort, "call">;
/** @internal */
export interface LogFile {
  readonly name: string;
  readonly url: string;
  readonly title: string;
  readonly type: string;
  readonly sizeBytes: string;
  readonly dateLabel: string;
  readonly dateHint?: string;
  readonly rawDateSeconds?: string;
  readonly redFlag: boolean;
}
/** Аргументы listLogs. */
export interface LogListInput {
  /** Имя лога без даты: xhttp, agent… */
  readonly type?: string;
  /** Часть имени файла; регистр не важен. */
  readonly nameContains?: string;
  /** Файлы не раньше этой даты сервера, ГГГГ-ММ-ДД. */
  readonly startDate?: string;
  /** Файлы не позже этой даты сервера, ГГГГ-ММ-ДД. */
  readonly endDate?: string;
  /** Сколько файлов пропустить: nextOffset прошлой страницы. */
  readonly offset?: number;
  /** Файлов на странице, 1–1000; по умолчанию 30. */
  readonly limit?: number;
}
/** @internal */
export interface LogListData {
  readonly files: readonly LogFile[];
  readonly total: number;
  readonly nextOffset?: number;
  readonly dateSemantics: "server calendar date; timezone unspecified";
}
/** Аргументы readLog: файл и сколько читать. */
export interface LogReadInput {
  /** Имя файла лога или короткое имя типа лога (например xhttp) из listLogs. */
  readonly file: string;
  /** Сколько байт с конца файла читать; по умолчанию: у readLog — сколько помещается в ответ, у searchLogs и followLog — до 512 КБ. Вместе с full не задаётся. */
  readonly tailBytes?: number;
  /** Читать весь файл, а не конец. */
  readonly full?: boolean;
}
/**
 * Собственный читатель сервера отказал на файле из списка и при повторной попытке. Причину
 * сервер не называет; на стендах это бывает, пока он пишет в этот файл.
 * @internal
 */
export class LogReadUnavailableError extends HcmError {
  constructor() {
    super(
      "LOG_READ_UNAVAILABLE",
      "Сервер не отдал текст лога и со второй попытки. Несколько секунд после каждой записанной строки он держит файл лога занятым.",
      "Повторить через несколько секунд. На нагруженном сервере лог за сегодня может не читаться вовсе; логи за прошлые даты читаются в любое время.",
    );
  }
}
/** @internal */
export interface LogReadData {
  readonly file: LogFile;
  readonly text: string;
  readonly requestedMode: "full" | "tail";
  readonly requestedTailBytes?: number;
  /** Фактически переданный серверу ограниченный диапазон; может быть меньше запрошенного хвоста. */
  readonly effectiveTailBytes: number;
  readonly sizeBytesBefore: string;
  readonly sizeBytesAfter: string;
  readonly serverTailNotice: boolean;
  readonly truncated: boolean;
  readonly returnedChars: number;
  readonly fingerprint: string;
}
/**
 * Почему followLog начал заново: overlap-not-found — прошлых событий в файле не найдено,
 * file-size-decreased — файл стал короче, ambiguous-overlap — прошлое событие встречается дважды.
 */
export type LogResetReason = "overlap-not-found" | "file-size-decreased" | "ambiguous-overlap";
/** Уровень события; определяется по словам в тексте. */
export type LogLevel = "normal" | "debug" | "info" | "warning" | "error" | "critical";
/** @internal */
export interface LogEvent {
  readonly sequence: number;
  readonly time?: string;
  readonly dateHint?: string;
  readonly context?: string;
  readonly level: LogLevel;
  readonly message: string;
  readonly text: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly partialBeginning?: boolean;
}
/** Аргументы searchLogs. */
export interface LogSearchInput extends LogReadInput {
  /** Часть текста события; регистр не важен. */
  readonly text?: string;
  /** Только события этого уровня. */
  readonly level?: LogLevel;
  /** Часть потока события — текста в квадратных скобках в начале сообщения. */
  readonly context?: string;
  /** Сколько подходящих событий пропустить: nextOffset прошлой страницы. */
  readonly offset?: number;
  /** Событий на странице, 1–1000; по умолчанию 100. */
  readonly limit?: number;
  /** Сначала новейшие совпадения; offset тогда считается с конца файла. */
  readonly newestFirst?: boolean;
  /** fingerprint прошлой страницы: если файл изменился, ошибка LOG_CHANGED. */
  readonly expectedFingerprint?: string;
}
/** @internal */
export interface LogSearchData {
  readonly file: LogFile;
  readonly events: readonly LogEvent[];
  readonly totalEvents: number;
  readonly matches: number;
  readonly fingerprint: string;
  readonly truncated: boolean;
  readonly nextOffset?: number;
}
/** Аргументы followLog. */
export interface LogFollowInput extends LogReadInput {
  /** cursor прошлого ответа; без него — последние 10 событий и новый cursor. */
  readonly cursor?: string;
}
/** @internal */
export interface LogFollowData {
  readonly file: LogFile;
  readonly events: readonly LogEvent[];
  readonly cursor: string;
  readonly changed: boolean;
  readonly gapPossible: boolean;
  readonly windowTruncated: boolean;
  readonly resetReason?: LogResetReason;
}

const LEVELS: readonly LogLevel[] = ["normal", "debug", "info", "warning", "error", "critical"];
const hash = (text: string): string => createHash("sha256").update(text).digest("hex");
function text(value: unknown, label: string, optional = false): string {
  if (typeof value === "string") return value;
  if (
    value !== null &&
    typeof value === "object" &&
    "#text" in value &&
    typeof value["#text"] === "string"
  )
    return value["#text"];
  if (optional && value === undefined) return "";
  throw new HcmError("LOG_REPORT_INVALID", `Отчёт сервера о логах: не читается ${label}.`);
}
function date(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  const source = requiredString(value, label);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(source) ||
    Number.isNaN(Date.parse(`${source}T00:00:00Z`)) ||
    new Date(`${source}T00:00:00Z`).toISOString().slice(0, 10) !== source
  )
    throw new HcmError("INVALID_LOG_DATE", `${label}: нужна дата в виде ГГГГ-ММ-ДД.`);
  return source;
}
const INVALID_LOG_FILE_HINT =
  "Передать имя файла .log (или x-local://Logs/имя.log) либо имя типа лога без даты (например xhttp) из logs.list.";

/** Короткое имя типа лога без пути, даты и расширения `.log` (например `xhttp`, `agent`, `auth-events`). @internal */
export function isLogTypeName(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 255 &&
    !/[./\\:\u0000-\u001F\u007F]/.test(value) &&
    value.trim().length > 0
  );
}

type LogTarget =
  | { readonly kind: "file"; readonly name: string }
  | { readonly kind: "type"; readonly type: string };

function parseLogTarget(value: unknown): LogTarget {
  const source = requiredString(value, "file");
  if (isLogTypeName(source)) return { kind: "type", type: source };
  return { kind: "file", name: selectedName(source) };
}

function compareLogFiles(left: LogFile, right: LogFile): number {
  return (
    (right.dateHint ?? "").localeCompare(left.dateHint ?? "") || left.name.localeCompare(right.name)
  );
}

function filename(value: unknown): string {
  const source = requiredString(value, "file");
  if (
    source.length > 255 ||
    /[\\/\u0000-\u001F\u007F]/.test(source) ||
    !/\.log$/i.test(source) ||
    source === "." ||
    source === ".."
  )
    throw new HcmError(
      "INVALID_LOG_FILE",
      "Нужно имя файла .log, его адрес или имя типа лога из logs.list; путь с папками не принимается.",
      INVALID_LOG_FILE_HINT,
    );
  return source;
}
/**
 * К какому логу относится файл: его имя без даты. Собственный столбец типа на сервере
 * сводит большинство логов в одну группу, поэтому по нему их не различить.
 * @internal
 */
export function logKind(name: string): string {
  return name.replace(/\.log$/i, "").replace(/[_-]?\d{4}-\d{2}-\d{2}.*$/, "") || name;
}
function decodeFollowCursor(token: string, expected: string | LogTarget): FollowCursor {
  try {
    if (token.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error();
    const raw = inputObject(JSON.parse(Buffer.from(token, "base64url").toString("utf8")));
    if (
      raw.version !== 1 ||
      typeof raw.file !== "string" ||
      typeof raw.fingerprint !== "string" ||
      !/^[0-9a-f]{16}$/.test(raw.fingerprint) ||
      typeof raw.sizeBytes !== "string" ||
      !/^\d+$/.test(raw.sizeBytes) ||
      raw.sizeBytes.length > 20 ||
      !Array.isArray(raw.anchors) ||
      raw.anchors.length > 8 ||
      raw.anchors.some((anchor) => typeof anchor !== "string" || !/^[0-9a-f]{16}$/.test(anchor))
    )
      throw new Error();
    const cursor = raw as unknown as FollowCursor;
    const cursorFile = selectedName(cursor.file);
    if (typeof expected === "string") {
      if (cursorFile !== selectedName(expected)) throw new Error();
    } else if (expected.kind === "file") {
      if (cursorFile !== expected.name) throw new Error();
    } else if (logKind(cursorFile) !== expected.type) {
      throw new Error();
    }
    return cursor;
  } catch {
    throw new HcmError("INVALID_LOG_CURSOR", "cursor неверен или получен для другого файла лога.");
  }
}

/**
 * Вычисляет новые события после прежнего cursor и строит новый cursor по тому же алгоритму,
 * что и Logs.follow. Используется и в Logs.follow, и в CLI при дочитывании omitted-пачки через logs.read.
 * @internal
 */
export function diffEventsAfterCursor(
  previous: FollowCursor | undefined,
  fileName: string,
  fingerprintFull: string,
  sizeBytes: string | number | bigint,
  events: readonly LogEvent[],
): {
  readonly events: readonly LogEvent[];
  readonly cursor: string;
  readonly changed: boolean;
  readonly gapPossible: boolean;
  readonly resetReason?: LogResetReason;
} {
  const hashes = events.map((event) => hash(event.text.replace(/\n+$/, "")).slice(0, 16));
  const fingerprint = fingerprintFull.slice(0, 16);
  const size = String(sizeBytes);
  let start = 0;
  let resetReason: LogResetReason | undefined;
  const changed = !previous || previous.fingerprint !== fingerprint || previous.sizeBytes !== size;
  if (previous) {
    if (BigInt(size) < BigInt(previous.sizeBytes)) resetReason = "file-size-decreased";
    else if (!changed) start = events.length;
    else {
      let matched = -1;
      let ambiguous = false;
      for (const anchor of [...previous.anchors].reverse()) {
        const first = hashes.indexOf(anchor);
        if (first < 0) continue;
        if (first !== hashes.lastIndexOf(anchor)) {
          ambiguous = true;
          continue;
        }
        matched = first;
        break;
      }
      if (matched >= 0) start = matched + 1;
      else resetReason = ambiguous ? "ambiguous-overlap" : "overlap-not-found";
    }
  }
  const encodedCursor = buildLogFollowCursorWithAnchors(
    fileName,
    fingerprintFull,
    size,
    hashes.slice(-8),
  )!;
  return {
    events: events.slice(start),
    cursor: encodedCursor,
    changed,
    gapPossible: !!resetReason,
    ...(resetReason === undefined ? {} : { resetReason }),
  };
}

/**
 * То же по строковому токену cursor (возвращает undefined, если токен или отпечаток нестандартные).
 * @internal
 */
export function sliceEventsAfterCursorToken(
  cursorToken: string,
  fileName: string,
  fingerprintFull: string,
  sizeBytes: string | number | bigint,
  events: readonly LogEvent[],
): ReturnType<typeof diffEventsAfterCursor> | undefined {
  if (!canBuildFollowCursor(fileName, fingerprintFull, sizeBytes)) return undefined;
  try {
    const previous = decodeFollowCursor(cursorToken, fileName);
    return diffEventsAfterCursor(previous, fileName, fingerprintFull, sizeBytes, events);
  } catch {
    return undefined;
  }
}

function canBuildFollowCursor(
  fileName: string,
  fingerprint: string,
  sizeBytes: string | number | bigint,
): { readonly canonical: string; readonly shortFp: string; readonly size: string } | undefined {
  const shortFp = fingerprint.slice(0, 16).toLowerCase();
  const size = String(sizeBytes);
  if (!/^[0-9a-f]{16}$/.test(shortFp) || !/^\d+$/.test(size) || size.length > 20) return undefined;
  try {
    return { canonical: canonicalUrl(selectedName(fileName)), shortFp, size };
  } catch {
    return undefined;
  }
}

function buildLogFollowCursorWithAnchors(
  fileName: string,
  fingerprint: string,
  sizeBytes: string | number | bigint,
  anchors: readonly string[],
): string | undefined {
  const meta = canBuildFollowCursor(fileName, fingerprint, sizeBytes);
  if (!meta) return undefined;
  const cursor: FollowCursor = {
    version: 1,
    file: meta.canonical,
    fingerprint: meta.shortFp,
    sizeBytes: meta.size,
    anchors: [...anchors],
  };
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

/**
 * Строит курсор logs.follow из снимка прочитанного лога (одно и то же чтение даёт и хвост, и курсор).
 * @internal
 */
export function buildLogFollowCursor(
  fileName: string,
  fingerprint: string,
  sizeBytes: string | number | bigint,
  events: readonly LogEvent[],
): string | undefined {
  const anchors = events
    .slice(-8)
    .map((event) => hash(event.text.replace(/\n+$/, "")).slice(0, 16));
  return buildLogFollowCursorWithAnchors(fileName, fingerprint, sizeBytes, anchors);
}

function canonicalUrl(name: string): string {
  return `x-local://Logs/${encodeURIComponent(name)}`;
}
function selectedName(value: unknown): string {
  const source = requiredString(value, "file");
  if (!source.includes("://")) return filename(source);
  let url: URL;
  let name: string;
  try {
    url = new URL(source);
    name = decodeURIComponent(url.pathname.slice(1));
  } catch {
    throw new HcmError("INVALID_LOG_FILE", "Адрес лога записан неверно.", INVALID_LOG_FILE_HINT);
  }
  if (
    url.protocol !== "x-local:" ||
    url.hostname.toLowerCase() !== "logs" ||
    url.username ||
    url.password ||
    url.port ||
    url.search ||
    url.hash
  )
    throw new HcmError(
      "INVALID_LOG_FILE",
      "Читаются только логи из папки Logs сервера: адрес вида x-local://Logs/имя.log.",
      INVALID_LOG_FILE_HINT,
    );
  return filename(name);
}

/**
 * Разбирает фактические ячейки таблицы данных от tools_report.server_log_report.
 * @internal
 */
export function parseLogReport(source: string): LogFile[] {
  const parsed = parseXml(source);
  if (Object.keys(parsed).length !== 1 || !Object.hasOwn(parsed, "data"))
    throw new HcmError("LOG_REPORT_INVALID", "Сервер вернул отчёт о логах в неожиданном виде.");
  const data = parsed.data;
  if (data === "") return [];
  const container = inputObject(data, "отчёт о логах").rs;
  if (container === undefined || container === "") return [];
  const raw = inputObject(container, "строки отчёта о логах").r;
  const rows = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  if (rows.length > 10000)
    throw new HcmError("LOG_REPORT_TOO_LARGE", "В отчёте сервера о логах больше 10000 строк.");
  const names = new Set<string>();
  return rows.map((value) => {
    const rawCells = inputObject(
      inputObject(value, "строка отчёта о логах").cs,
      "ячейки строки отчёта о логах",
    ).c;
    if (!Array.isArray(rawCells) || rawCells.length < 7)
      throw new HcmError(
        "LOG_REPORT_INVALID",
        "В строке отчёта сервера о логах меньше семи ячеек.",
      );
    const cells = rawCells.map((cell) =>
      cell === "" ? {} : inputObject(cell, "ячейка отчёта о логах"),
    );
    const name = filename(text(cells[2]!.t, "имя файла"));
    const reportedUrl = text(cells[6]!.t, "адрес файла");
    if (selectedName(reportedUrl) !== name)
      throw new HcmError(
        "LOG_REPORT_INVALID",
        "В отчёте сервера о логах адрес файла не совпадает с его именем.",
      );
    if (names.has(name))
      throw new HcmError("LOG_REPORT_INVALID", "В отчёте сервера о логах имя файла повторяется.");
    names.add(name);
    const sizeBytes = text(cells[3]!.r ?? cells[3]!.t, "размер файла");
    if (!/^\d{1,20}$/.test(sizeBytes) || BigInt(sizeBytes) > 0xffffffffffffffffn)
      throw new HcmError(
        "LOG_REPORT_INVALID",
        "В отчёте сервера о логах размер файла — не целое неотрицательное число.",
      );
    const dateLabel = text(cells[1]!.t, "дата", true);
    const dateFromName = /(?:^|[_-])(\d{4}-\d{2}-\d{2})(?:\D|$)/.exec(name)?.[1];
    const labelMatch = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(dateLabel);
    const dateHint =
      dateFromName ??
      (labelMatch ? `${labelMatch[3]}-${labelMatch[2]}-${labelMatch[1]}` : undefined);
    const rawDateSeconds = text(cells[1]!.r, "дата в секундах", true);
    return {
      name,
      url: canonicalUrl(name),
      title: text(cells[0]!.t, "заголовок", true),
      type: logKind(name),
      sizeBytes,
      dateLabel,
      ...(dateHint === undefined ? {} : { dateHint }),
      ...(rawDateSeconds === "" ? {} : { rawDateSeconds }),
      redFlag: text(cells[5]!.t, "признак redFlag", true) === "true",
    };
  });
}

// Сервер не пишет уровень; отказ попадает в лог голой русской строкой вроде «Элемент не найден».
const ERROR_WORDS =
  /\b(?:error|exception|failed|denied|invalid)\b|not defined|not found|not allowed|unknown object property|unknown method|unregistered|wrong number of arguments|already declared|(?:^|\s)major:|ошибк|не найден|не удалось|исключени|недопустим|отказано|запрещ[её]н|уже открыт|невозможно/i;
function severity(message: string): LogLevel {
  if (/\b(?:critical|fatal)\b|критическ/i.test(message)) return "critical";
  if (ERROR_WORDS.test(message)) return "error";
  if (/\b(?:warning|warn)\b|предупрежд/i.test(message)) return "warning";
  if (/\b(?:debug|trace)\b/i.test(message)) return "debug";
  if (/\b(?:info|information|inform)\b/i.test(message)) return "info";
  return "normal";
}
/**
 * Сохраняет строки продолжения и стеки; время остаётся текстом в местном времени сервера.
 * @internal
 */
export function parseLogEvents(
  source: string,
  dateHint?: string,
  partialBeginning = false,
): LogEvent[] {
  const lines = source
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .split("\n");
  if (lines.at(-1) === "") lines.pop();
  const events: Array<{
    sequence: number;
    time?: string;
    dateHint?: string;
    context?: string;
    message: string;
    lines: string[];
    lineStart: number;
    lineEnd: number;
    partialBeginning?: boolean;
  }> = [];
  for (const [index, line] of lines.entries()) {
    const match = /^\s{0,3}((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:[.,]\d+)?)(?:\s+(.*)|$)/.exec(line);
    if (match || (!events.length && line !== "")) {
      let message = match?.[2] ?? line;
      const context = /^\[([^\]]+)\]\s*/.exec(message);
      if (context) message = message.slice(context[0].length);
      events.push({
        sequence: events.length + 1,
        ...(match?.[1] === undefined ? {} : { time: match[1] }),
        ...(dateHint === undefined ? {} : { dateHint }),
        ...(context?.[1] === undefined ? {} : { context: context[1] }),
        message,
        lines: [line],
        lineStart: index + 1,
        lineEnd: index + 1,
        ...(!events.length && partialBeginning ? { partialBeginning: true } : {}),
      });
    } else if (events.length) {
      const last = events.at(-1)!;
      last.lines.push(line);
      last.lineEnd = index + 1;
    }
  }
  // Каждое завершённое тело оценивается один раз. Время и контекст остаются в тексте, но
  // на серьёзность влияют только первое сообщение и его строки продолжения.
  return events.map(({ lines, ...event }) => ({
    ...event,
    level: severity([event.message, ...lines.slice(1)].join("\n")),
    text: lines.join("\n"),
  }));
}

function rpcString(value: unknown): string {
  const result = inputObject(value, "ответ функции сервера");
  if (result.valueType !== "string" || typeof result.lexicalValue !== "string")
    throw new HcmError("LOG_RESPONSE_INVALID", "Функция сервера вернула не строку.");
  return result.lexicalValue;
}
interface FollowCursor {
  version: 1;
  file: string;
  fingerprint: string;
  sizeBytes: string;
  anchors: string[];
}

/**
 * Максимальный размер окна tailBytes, который помещается в maxResponseBytes с учётом XML-экранирования.
 * @internal
 */
export function maxLogTailBytes(maxResponseBytes: number): number {
  return Math.max(1, Math.floor((maxResponseBytes - 512) / 6));
}

/**
 * Доступ к логам только удалённо: два существующих проверенных метода чтения платформы.
 * @internal
 */
export class LogReader {
  private readonly maxTailBytes: number;
  private readonly busyMs: number;
  private readonly busyUntil = new Map<string, number>();
  constructor(
    private readonly gateway: LogGateway,
    options: { readonly maxResponseBytes: number; readonly logBusyMs?: number },
  ) {
    this.busyMs = options.logBusyMs ?? 5500;
    if (!Number.isSafeInteger(options.maxResponseBytes) || options.maxResponseBytes < 1024)
      throw new HcmError("INVALID_ARGUMENT", "maxResponseBytes: нужно целое число не меньше 1024.");
    this.maxTailBytes = maxLogTailBytes(options.maxResponseBytes);
  }
  /**
   * Сервер держит файл лога за собой около пяти секунд после записи в него строки
   * (замер на 2025.1.1333 и 2025.2.1535) и всё это время отказывает в чтении. Пауза
   * ведётся отдельно по типу лога, чтобы отказ в xhttp не задерживал чтение других логов.
   */
  serverWroteLog(type = "xhttp"): void {
    const key = logKind(type);
    this.busyUntil.set(key, Math.max(this.busyUntil.get(key) ?? 0, Date.now() + this.busyMs));
  }
  private busyRemaining(type: string): number {
    const key = logKind(type);
    const wait = (this.busyUntil.get(key) ?? 0) - Date.now();
    if (wait <= 0) {
      this.busyUntil.delete(key);
      return 0;
    }
    return wait;
  }
  private async whileBusy(type: string): Promise<void> {
    const wait = this.busyRemaining(type);
    if (wait > 0) await sleepAbortable(wait, currentRequestSignal());
  }
  private async allFiles(): Promise<LogFile[]> {
    const params =
      "<func_params><server_log_report><type_id>all</type_id><show_alert>false</show_alert></server_log_report></func_params>";
    const response = await this.gateway.call("native.rpc.call", {
      target: "tools_report.server_log_report",
      args: [rpcArgument(encodeURIComponent(params))],
    });
    return parseLogReport(rpcString(response));
  }
  async list(input: LogListInput = {}): Promise<LogListData> {
    const start = date(input.startDate, "startDate");
    const end = date(input.endDate, "endDate");
    if (start && end && start > end)
      throw new HcmError("INVALID_LOG_DATE", "startDate позже endDate.");
    const offset = boundedInteger(input.offset, 0, Number.MAX_SAFE_INTEGER, "offset");
    const limit = boundedInteger(input.limit, 30, 1000, "limit");
    if (!limit) throw new HcmError("INVALID_ARGUMENT", "limit: нужно число больше нуля.");
    const type = input.type === undefined ? undefined : requiredString(input.type, "type");
    const filter =
      input.nameContains === undefined
        ? undefined
        : requiredString(input.nameContains, "nameContains").toLowerCase();
    const files = (await this.allFiles())
      .filter(
        (file) =>
          (!type || file.type === type) &&
          (!filter || file.name.toLowerCase().includes(filter)) &&
          (!start || (file.dateHint !== undefined && file.dateHint >= start)) &&
          (!end || (file.dateHint !== undefined && file.dateHint <= end)),
      )
      // Сервер перечисляет по имени, поэтому первая страница — самые старые файлы первого лога.
      .sort(compareLogFiles);
    return {
      files: files.slice(offset, offset + limit),
      total: files.length,
      ...(offset + limit < files.length ? { nextOffset: offset + limit } : {}),
      dateSemantics: "server calendar date; timezone unspecified",
    };
  }
  async read(input: LogReadInput): Promise<LogReadData> {
    const target = parseLogTarget(input.file);
    if (input.full !== undefined && typeof input.full !== "boolean")
      throw new HcmError("INVALID_ARGUMENT", "full: нужно true или false.");
    if (input.full && input.tailBytes !== undefined)
      throw new HcmError("INVALID_ARGUMENT", "Нужно указать full или tailBytes, но не оба.");
    const tailBytes = boundedInteger(
      input.tailBytes,
      Math.min(524288, this.maxTailBytes),
      this.maxTailBytes,
      "tailBytes",
    );
    if (!tailBytes) throw new HcmError("INVALID_ARGUMENT", "tailBytes: нужно число больше нуля.");
    const refused = (error: unknown): error is WsHcmApiError =>
      error instanceof WsHcmApiError &&
      error.kind === "soap-fault" &&
      error.status === 500 &&
      error.operation === "CallMethod" &&
      error.requestSent !== false &&
      !isTransportFailure(error);
    // Размер и диапазон заново на каждой попытке: отклонённое чтение пишет в лог свою строку.
    // Ожидание занятости нужно только для актуального файла своего типа лога, а не для архивных дат.
    const attempt = async (retry: boolean, fixedName?: string) => {
      const locate = async (exactName?: string) => {
        const files = await this.allFiles();
        const found =
          exactName !== undefined
            ? files.find((item) => item.name === exactName)
            : target.kind === "file"
              ? files.find((item) => item.name === target.name)
              : files.filter((item) => item.type === target.type).sort(compareLogFiles)[0];
        if (!found)
          throw exactName === undefined && target.kind === "type"
            ? new HcmError(
                "LOG_NOT_FOUND",
                `Файлы лога типа «${target.type}» не найдены.`,
                "Список доступных типов и файлов показывает logs.list.",
              )
            : new HcmError(
                "LOG_NOT_FOUND",
                "Такого файла нет среди логов сервера.",
                "Имена файлов показывает logs.list. Файлы вне списка логов не читаются.",
              );
        return { files, file: found };
      };
      let { files, file } = await locate(fixedName);
      const isArchived =
        file.dateHint !== undefined &&
        files.some(
          (other) =>
            other.type === file.type &&
            other.dateHint !== undefined &&
            other.dateHint > file.dateHint!,
        );
      if (!retry && !isArchived && this.busyRemaining(file.type) > 0) {
        await this.whileBusy(file.type);
        ({ file } = await locate(file.name));
      }
      const sizeBefore = BigInt(file.sizeBytes);
      if (input.full && sizeBefore > BigInt(this.maxTailBytes))
        throw new HcmError(
          "LOG_TOO_LARGE",
          "Лог целиком не помещается в предел чтения подключения.",
          "Нужно прочитать конец файла (tailBytes) или увеличить maxResponseBytes подключения.",
        );
      // Штатная функция берёт LoadUrlData для null или слишком большого хвоста. Активные
      // логи сервера могут отклонить режим совместного доступа этого загрузчика. Диапазон не
      // больше известного размера файла (включая равенство) выбирает LoadFileDataRange; это
      // всё равно зависит от правил доступа и совместного использования на сервере.
      const effectiveTailBytes = Number(
        input.full || sizeBefore < BigInt(tailBytes) ? sizeBefore : BigInt(tailBytes),
      );
      try {
        const response = await this.gateway.call("native.rpc.call", {
          target: "tools.load_url_data_server",
          args: [rpcArgument(file.url), rpcArgument(effectiveTailBytes)],
        });
        return { ok: true as const, file, sizeBefore, effectiveTailBytes, response };
      } catch (error) {
        if (!refused(error)) throw error;
        return { ok: false as const, refusal: error, fileName: file.name, fileType: file.type };
      }
    };
    let read = await attempt(false);
    if (!read.ok) {
      const { refusal: first, fileName, fileType } = read;
      // Отклонённое чтение само пишется в лог сервера, поэтому ожидание идёт заново отсюда.
      this.serverWroteLog(fileType);
      await this.whileBusy(fileType);
      read = await attempt(true, fileName);
      if (!read.ok) {
        const unavailable = new LogReadUnavailableError();
        for (const error of [first, read.refusal])
          if (error.cleanupError !== undefined) attachCleanupError(unavailable, error.cleanupError);
        throw unavailable;
      }
    }
    const { file, sizeBefore, effectiveTailBytes, response } = read;
    const returned = rpcString(response);
    const notice =
      /^Показано последние (\d+) байт файла\. Для просмотра всего файла его нужно сохранить\.\r?\n/.exec(
        returned,
      );
    if (notice && notice[1] !== String(effectiveTailBytes))
      throw new HcmError(
        "LOG_RESPONSE_INVALID",
        "Сервер сообщил не тот размер прочитанного конца файла, который был запрошен.",
      );
    const after = (await this.allFiles()).find((item) => item.name === file.name);
    if (
      !after ||
      BigInt(after.sizeBytes) < sizeBefore ||
      (sizeBefore === 0n && BigInt(after.sizeBytes) !== 0n) ||
      (input.full && BigInt(after.sizeBytes) !== sizeBefore) ||
      ((input.full || sizeBefore === 0n) &&
        (file.rawDateSeconds !== after.rawDateSeconds ||
          file.dateHint !== after.dateHint ||
          file.dateLabel !== after.dateLabel)) ||
      !notice
    )
      throw new HcmError(
        "LOG_CHANGED",
        "Лог изменился или исчез, пока читался.",
        "Чтение нужно повторить: прочитанный текст отброшен. Список файлов покажет logs.list.",
      );
    const body = returned.slice(notice[0].length);
    if (effectiveTailBytes === 0 && body !== "")
      throw new HcmError("LOG_RESPONSE_INVALID", "Сервер вернул текст, хотя файл лога пуст.");
    return {
      file: after,
      text: body,
      requestedMode: input.full ? "full" : "tail",
      ...(input.full ? {} : { requestedTailBytes: tailBytes }),
      effectiveTailBytes,
      sizeBytesBefore: file.sizeBytes,
      sizeBytesAfter: after.sizeBytes,
      serverTailNotice: true,
      truncated:
        sizeBefore > BigInt(effectiveTailBytes) ||
        BigInt(after.sizeBytes) > BigInt(effectiveTailBytes),
      returnedChars: body.length,
      fingerprint: hash(body),
    };
  }
  async search(input: LogSearchInput): Promise<LogSearchData> {
    if (input.level !== undefined && !LEVELS.includes(input.level))
      throw new HcmError(
        "INVALID_LOG_LEVEL",
        "level: нужно одно из normal, debug, info, warning, error, critical.",
      );
    const offset = boundedInteger(input.offset, 0, Number.MAX_SAFE_INTEGER, "offset");
    const limit = boundedInteger(input.limit, 100, 1000, "limit");
    if (!limit) throw new HcmError("INVALID_ARGUMENT", "limit: нужно число больше нуля.");
    const query =
      input.text === undefined ? undefined : requiredString(input.text, "text").toLowerCase();
    const context =
      input.context === undefined
        ? undefined
        : requiredString(input.context, "context").toLowerCase();
    const read = await this.read(input);
    if (input.expectedFingerprint !== undefined && input.expectedFingerprint !== read.fingerprint)
      throw new HcmError(
        "LOG_CHANGED",
        "Лог изменился между страницами поиска.",
        "Поиск нужно начать с первой страницы и дальше передавать fingerprint из нового ответа.",
      );
    const all = parseLogEvents(read.text, read.file.dateHint, read.truncated);
    const events = all.filter(
      (event) =>
        (!input.level || event.level === input.level) &&
        (!query || event.text.toLowerCase().includes(query)) &&
        (!context || event.context?.toLowerCase().includes(context)),
    );
    if (input.newestFirst === true) events.reverse();
    return {
      file: read.file,
      events: events.slice(offset, offset + limit),
      totalEvents: all.length,
      matches: events.length,
      fingerprint: read.fingerprint,
      truncated: read.truncated,
      ...(offset + limit < events.length ? { nextOffset: offset + limit } : {}),
    };
  }
  async follow(input: LogFollowInput): Promise<LogFollowData> {
    const target = parseLogTarget(input.file);
    const previous =
      input.cursor === undefined ? undefined : decodeFollowCursor(input.cursor, target);
    const read = await this.read(input);
    const events = parseLogEvents(read.text, read.file.dateHint, read.truncated);
    // Завершающий перевод строки файла при дозаписи становится разделителем перед новым событием.
    // В якорях перекрытия игнорируются лишь завершающие переводы строк; текст событий сохраняется.
    // Курсор ездит с каждым вызовом, поэтому несёт короткие метки: 64 бита различают
    // события одного окна, а для поиска перекрытия хватает последних восьми событий.
    // Если слежение идёт по короткому имени типа и появился файл нового дня, начинаем с него с gapPossible.
    const switchedFile = previous !== undefined && selectedName(previous.file) !== read.file.name;
    const diff = diffEventsAfterCursor(
      switchedFile ? undefined : previous,
      read.file.url,
      read.fingerprint,
      read.file.sizeBytes,
      events,
    );
    return {
      file: read.file,
      events: diff.events,
      cursor: diff.cursor,
      changed: diff.changed,
      gapPossible: switchedFile || diff.gapPossible,
      windowTruncated: read.truncated,
      ...(switchedFile
        ? { resetReason: "overlap-not-found" as const }
        : diff.resetReason === undefined
          ? {}
          : { resetReason: diff.resetReason }),
    };
  }
}
