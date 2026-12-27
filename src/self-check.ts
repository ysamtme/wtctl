import { permissionHint } from "./config.js";
import type { ConnectionConfig } from "./contracts.js";
import { HcmError, inputObject, requiredString } from "./errors.js";
import { WsHcmApiError } from "./protocol/error.js";
import { languageFileUrl, serverDatabases } from "./schema.js";
import { platformFailure } from "./platform-errors.js";

/** Ответ check: шаги проверки и их итог. */
export interface CheckData {
  /** Версия сервера, если шаг version прошёл. */
  version?: string;
  /** Язык интерфейса сервера: ru, en… */
  language?: string;
  /** Права подключения. */
  permissions: ConnectionConfig["permissions"];
  /** Шаги проверки по порядку. */
  checks: {
    /** Шаг: login, version, appInfo, query, document, schema, titles, libraries, logs, portal, execute. */
    name: string;
    /** ok — прошёл, failed — не прошёл, skipped — не выполнялся. */
    result: "ok" | "failed" | "skipped";
    /** Почему шаг не прошёл или пропущен. */
    reason?: string;
  }[];
  /** Сколько шагов в каждом исходе. */
  summary: {
    /** Прошли. */
    ok: number;
    /** Не прошли. */
    failed: number;
    /** Пропущены. */
    skipped: number;
  };
}
type Invoke = (id: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;
/** Шаг не прошёл по причине, которую проба называет сама. */
class CheckFailure extends Error {}

const networkLossChecks = new WeakSet<CheckData>();

/** @internal */
export function checkHasNetworkLoss(data: CheckData): boolean {
  return networkLossChecks.has(data);
}

/**
 * Фиксированные пробы не сохраняют в отчёте ни payload сервера, ни тексты ошибок.
 * @internal
 */
export async function checkServer(config: ConnectionConfig, invoke: Invoke): Promise<CheckData> {
  const report: CheckData = {
    permissions: config.permissions,
    checks: [],
    summary: { ok: 0, failed: 0, skipped: 0 },
  };
  let info: Record<string, unknown> = {};
  const rows = (value: unknown): Record<string, unknown>[] =>
    Array.isArray(value) ? value.filter((v) => v && typeof v === "object") : [];
  const text = (value: unknown, max = 128): string => {
    const result = requiredString(value, "ответ проверки");
    if (result.length > max) throw new Error();
    return result;
  };
  const probe = async (
    name: string,
    id: string,
    args = {},
    accept = (_: unknown): void => {},
  ): Promise<void> => {
    const skipped =
      name !== "login" && report.checks[0]?.result === "failed"
        ? "сессия не открыта"
        : name === "execute" && !config.permissions.execute
          ? `выполнение кода не разрешено подключением. ${permissionHint(config, "execute")}`
          : undefined;
    if (skipped) {
      report.checks.push({ name, result: "skipped", reason: skipped });
      return;
    }
    // Каждый запрос уже ограничен транспортом; это ограничивает пробу из нескольких запросов
    // и отменяет зависший сетевой запрос, чтобы не держать очередь шлюза.
    const controller = new AbortController();
    let late = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          late = true;
          controller.abort();
          reject(new Error());
        }, config.timeoutMs);
      });
      const pending = invoke(id, args, controller.signal);
      pending.catch(() => {});
      accept(await Promise.race([pending, timeout]));
      report.checks.push({ name, result: "ok" });
    } catch (error) {
      const status = error instanceof WsHcmApiError ? error.status : undefined;
      if (
        late ||
        (error instanceof WsHcmApiError &&
          error.kind === "http" &&
          (status === undefined ||
            (name !== "portal" && (status === 502 || status === 503 || status === 504))))
      ) {
        networkLossChecks.add(report);
      }
      // Первый шаг — там, где проявляется неверный адрес, остановленный сервер или неверный пароль.
      const explained =
        error instanceof WsHcmApiError && (name === "login" || status === undefined)
          ? platformFailure(error, config.baseUrl)
          : undefined;
      const reason = late
        ? "превышено время проверки"
        : error instanceof CheckFailure
          ? error.message
          : status === 500 && name === "portal"
            ? "HTTP 500: проверить порт в объекте «хост» и адрес подключения"
            : explained
              ? [explained.message, explained.hint].filter(Boolean).join(" ")
              : status !== undefined
                ? `HTTP ${status}`
                : error instanceof HcmError
                  ? `проверка не пройдена: ${error.code}`
                  : "проверка не пройдена";
      report.checks.push({ name, result: "failed", reason });
    } finally {
      clearTimeout(timer);
    }
  };
  await probe("login", "native.session.open", {}, (v) => {
    if (inputObject(v).opened !== true) throw new Error();
  });
  await probe("version", "runtime.status", {}, (v) => {
    report.version = text(inputObject(v).version);
  });
  await probe("appInfo", "native.spxml2.getAppInfo", { fastStart: true }, (v) => {
    info = inputObject(v);
    if (typeof info.ui_lang_id === "string") report.language = text(info.ui_lang_id, 16);
    const database = serverDatabases(info).find((db) => db.id === text(info.default_db_name));
    if (!database?.catalogs.length) throw new Error();
  });
  await probe(
    "query",
    "runtime.query",
    { catalog: "collaborators", limit: 1, fields: ["id"] },
    (v) => {
      // Неполная первая страница — запрос, который отвергла база: так отвечает runtime.query.
      if (inputObject(v).incomplete === true)
        throw new CheckFailure("база данных отвергла запрос; причина — в логе spxml_unibridge");
    },
  );
  await probe("document", "objects.get", {
    url: rows(info.shared_docs).find((doc) => doc.id === "custom_templates")?.url,
  });
  await probe("schema", "schema.get", { type: "collaborator", cursor: 0 }, (v) => {
    const fields = rows(inputObject(v).fields);
    if (!fields.length || !fields.some((f) => String(f.origin).startsWith("inherited:")))
      throw new Error();
  });
  await probe("titles", "objects.get", { url: languageFileUrl(info.ui_lang_id) });
  await probe("libraries", "rpc.list", { library: "tools", limit: 1 }, (v) => {
    if (inputObject(v).source !== "server") throw new Error();
  });
  await probe("logs", "logs.list", { limit: 1 });
  await probe("portal", "anonymous.diagnostics.portal", {}, (v) => {
    const status = Number(inputObject(v).status);
    if (!Number.isInteger(status) || status < 100 || status > 599) throw new Error();
    if (status >= 500) throw new WsHcmApiError("http", "Ошибка портала", { status });
  });
  await probe("execute", "execute.script", { code: "RESULT = [1 + 1];" }, (v) => {
    const result = inputObject(v).result;
    if (!Array.isArray(result) || result.length !== 1 || String(result[0]) !== "2")
      throw new Error();
  });
  for (const { result } of report.checks) report.summary[result]++;
  return report;
}
