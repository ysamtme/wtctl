import { createRequire as __wtctlRequire } from "node:module";
const require = __wtctlRequire(import.meta.url);
import {
  HcmRuntime
} from "./chunks/chunk-KVVU7E3H.js";
import {
  HcmError,
  boundedInteger,
  describeHcmOperation,
  errorInFrontendTerms,
  executeScriptJson,
  hcmErrorInFrontendTerms,
  isMissingObjectMeta,
  listHcmOperations,
  loadConfig,
  localOperationFailure,
  readAllStoredJson,
  scriptStoredResultId,
  sleepAbortable,
  withRequestSignal
} from "./chunks/chunk-2ZKTWVY2.js";
import "./chunks/chunk-B2YFOVPZ.js";
import {
  parsePhysicalObjectId
} from "./chunks/chunk-4NTTACUS.js";
import "./chunks/chunk-LV7Y4FOL.js";

// src/sdk.ts
var HcmOperationError = class extends HcmError {
  constructor(result, operationError = result.error) {
    super(
      operationError?.code ?? "OPERATION_FAILED",
      operationError?.message ?? "Операция не выполнена.",
      operationError?.hint,
      operationError?.details,
      operationError?.mutationOutcome
    );
    Object.defineProperty(this, "result", { value: result, enumerable: false });
    Object.defineProperty(this, "operationError", { value: operationError, enumerable: false });
  }
  /** error ответа, как его вернула операция. */
  toJSON() {
    return this.operationError ?? super.toJSON();
  }
};
var HcmStoredResultError = class extends HcmOperationError {
  /** ID сохранённого результата: его читают readAllResult, readResult и exportResult. */
  resultId;
  constructor(result, resultId) {
    super(result, {
      code: "RESULT_STORED",
      message: "Результат сохранён локально; в data.preview только начало данных.",
      hint: "Ответ больше outputLimitBytes. Дочитать целиком — client.readAllResult(resultId), прочитать частями — client.readResult({ resultId }), сохранить в файл — client.exportResult({ resultId, path }). Поднять предел — loadConfig({ settings: { outputLimitBytes } }).",
      retryable: false,
      details: { resultId }
    });
    this.resultId = resultId;
  }
};
var HcmCleanupError = class extends HcmError {
  constructor(value) {
    super(
      "CLEANUP_FAILED",
      "Операция завершилась, но закрыть подключение не удалось.",
      "Результат сохранён в error.value. Операцию из-за ошибки закрытия не повторять.",
      { operationSucceeded: true },
      void 0
    );
    Object.defineProperty(this, "value", { value, enumerable: false });
  }
};
function parseSdkObjectId(id) {
  try {
    return parsePhysicalObjectId(id);
  } catch (error) {
    throw new HcmError(
      "INVALID_ARGUMENT",
      error instanceof Error ? error.message : "ID объекта записан неверно.",
      'ID передаётся строкой: "0x65D0B9F8F3D6EBB9" или "7336568271880514489".',
      { path: "id" }
    );
  }
}
function toDecimalId(id) {
  return parseSdkObjectId(id).toString(10);
}
function toHexId(id) {
  return `0x${parseSdkObjectId(id).toString(16).toUpperCase().padStart(16, "0")}`;
}
function describeHcmOperation2(id) {
  try {
    return describeHcmOperation(id);
  } catch (error) {
    if (error instanceof HcmError) throw hcmErrorInFrontendTerms(error, "sdk");
    throw error;
  }
}
var clientConnection = (runtime) => runtime instanceof HcmRuntime ? runtime.config.name : "default";
var localFailure = (operationId, connection, startedAt, error) => localOperationFailure(operationId, connection, startedAt, error);
var storedResultId = scriptStoredResultId;
async function readStoredPage(client, result, resultId, check, options) {
  const full = await client.readAllResult(resultId, options);
  if (!full.ok && full.error.code === "ABORTED") throw new HcmOperationError(full);
  if (!full.ok || full.meta.truncated || !check(full.data))
    throw new HcmStoredResultError(result, resultId);
  return full.data;
}
function unwrap(result) {
  if (!result.ok) throw new HcmOperationError(result);
  if (result.meta.truncated === true) {
    const resultId = storedResultId(result);
    if (resultId) throw new HcmStoredResultError(result, resultId);
    throw new HcmOperationError(result, {
      code: "RESULT_TRUNCATED",
      message: "Полный результат отсутствует в ответе.",
      hint: "Проверить meta и настройку outputLimitBytes; в data.preview только начало данных.",
      retryable: false
    });
  }
  return result.data;
}
function callOperation(client, id, args = {}, options) {
  return client.call(id, args, options);
}
var HcmClient = class {
  /** @internal */
  runtime;
  constructor(connection) {
    this.runtime = "call" in connection ? connection : new HcmRuntime(connection);
  }
  /** Операции клиента, по странице: поиск по словам, теме, группе, эффекту. Сервер не вызывается. */
  listOperations(filter) {
    return this.runtime.listOperations(filter);
  }
  /** Описание операции по ID со схемой аргументов; неизвестный ID — HcmError UNKNOWN_OPERATION. */
  describe(id) {
    try {
      return this.runtime.describe(id);
    } catch (error) {
      if (error instanceof HcmError) throw hcmErrorInFrontendTerms(error, "sdk");
      throw error;
    }
  }
  /**
   * Любая операция по ID: call("native.lds.loadDoc", {url}). Аргументы — как в describe(id).
   * Тип data задаёт параметр T; клиент его не проверяет.
   */
  call(id, args = {}, options) {
    return withRequestSignal(
      options?.signal,
      async () => errorInFrontendTerms(await this.runtime.call(id, args), "sdk")
    );
  }
  // Методы с параметром-типом и методы на низкоуровневые операции зовут this.call: тип ответа
  // здесь утверждается, обработчик общий и не знает типа вызывающего.
  /** Несколько объектов за один вызов, до 100; у непрочитанного объекта в его элементе стоит error. */
  getMany(input, options) {
    return this.call("objects.get", { ...input }, options);
  }
  /** Связь с сервером: версия сервера, база данных (database), userId и права подключения. Ничего не меняет. */
  status(options) {
    return callOperation(this, "runtime.status", {}, options);
  }
  /**
   * Проверка подключения по шагам: вход, версия, запрос, документ, схема, библиотеки, логи, портал;
   * при праве execute — ещё код на сервере. Запись не проверяется.
   */
  check(options) {
    return callOperation(this, "runtime.check", {}, options);
  }
  /** Сведения о сервере, которые он отдаёт админке при запуске: версия, ОС, база, папки. */
  serverInfo(input = {}, options) {
    return callOperation(this, "server.info", { ...input }, options);
  }
  /** Есть ли файл или папка по адресу x-local://…; о содержимом и правах ответ ничего не говорит. */
  fileExists(input, options) {
    return callOperation(this, "files.exists", { ...input }, options);
  }
  readFile(input, options) {
    return callOperation(this, "files.read", { ...input }, options);
  }
  /** Один уровень папки сервера: файлы с размером и вложенные папки. Нужно право execute. */
  listFiles(input, options) {
    return callOperation(this, "files.list", { ...input }, options);
  }
  /**
   * Записывает файл по адресу x-local://… целиком из text, base64 или файла на диске (file) и сверяет
   * записанное; папки сервер создаёт сам. Нужно право write, в папку кода (wt, wtv, custom…) — ещё
   * execute.
   */
  writeFile(input, options) {
    return callOperation(this, "files.write", { ...input }, options);
  }
  /** Удаляет файл по адресу x-local://…. Нужно право write, в папке кода — ещё execute. */
  deleteFile(input, options) {
    return callOperation(this, "files.delete", { ...input }, options);
  }
  /**
   * Одна страница поиска: в каталоге по условиям или запросом XQuery (ему нужно право execute).
   * Дальше — startPosition: nextStartPosition; все страницы сразу перебирает queryRows.
   */
  query(input, options) {
    return this.call("runtime.query", { ...input }, options);
  }
  /**
   * Строки каталога или запроса XQuery со всех страниц по порядку; страницы листает сам.
   * Аргументы те же, что у query. Страницу, которая не поместилась в outputLimitBytes и
   * сохранилась локально, дочитывает через readAllResult. Неполная страница (incomplete) —
   * ошибка QUERY_INCOMPLETE после её строк.
   */
  async *queryRows(input, options) {
    let args = input;
    for (; ; ) {
      const result = await this.query(args, options);
      const storedId = result.ok && result.meta.truncated ? storedResultId(result) : void 0;
      const page = storedId ? await readStoredPage(
        this,
        result,
        storedId,
        (value) => value !== null && typeof value === "object" && Array.isArray(value.items),
        options
      ) : unwrap(result);
      yield* page.items;
      if (page.incomplete)
        throw new HcmOperationError(result, {
          code: "QUERY_INCOMPLETE",
          message: "Страница запроса неполная: строки после неё не прочитаны.",
          ...page.hint === void 0 ? {} : { hint: page.hint },
          retryable: false
        });
      if (page.nextStartPosition === void 0) return;
      args = { ...input, startPosition: page.nextStartPosition };
    }
  }
  /** Документ объекта по id или url; fields — только эти поля верхнего уровня. */
  get(input, options) {
    return this.call("objects.get", { ...input }, options);
  }
  create(input, options) {
    return callOperation(this, "objects.create", { ...input }, options);
  }
  patch(input, options) {
    return callOperation(this, "objects.patch", { ...input }, options);
  }
  async delete(input, options) {
    const invalid = (message) => localFailure("objects.delete", clientConnection(this.runtime), performance.now(), {
      code: "INVALID_ARGUMENT",
      message,
      retryable: false,
      mutationOutcome: "not_sent",
      details: { path: "ignoreMissing" }
    });
    if ("ids" in input && input.ids !== void 0) {
      if (input.ignoreMissing !== void 0)
        return invalid("ignoreMissing не задаётся вместе с ids.");
      return callOperation(this, "objects.delete", { ...input }, options);
    }
    const { ignoreMissing, ...rest } = input;
    if (ignoreMissing !== void 0 && typeof ignoreMissing !== "boolean")
      return invalid("ignoreMissing: нужно true или false.");
    const result = await callOperation(
      this,
      "objects.delete",
      { ...rest },
      options
    );
    const isMissing = ignoreMissing === true && !result.ok && result.error.mutationOutcome === "not_sent" && (this.runtime instanceof HcmRuntime ? isMissingObjectMeta(result.meta) : (result.error.code === "PLATFORM_SOAP-FAULT" || result.error.code === "PLATFORM_HTTP") && result.error.details?.status === 500);
    if (!isMissing) return result;
    return {
      ok: true,
      data: {
        missing: true,
        ...rest.id === void 0 ? {} : { id: rest.id },
        ...rest.url === void 0 ? {} : { url: rest.url },
        mutationOutcome: "not_sent"
      },
      meta: {
        operationId: result.meta.operationId,
        connection: result.meta.connection,
        durationMs: result.meta.durationMs
      }
    };
  }
  /** Поля типа объекта по странице: свои, унаследованные, настраиваемые и поля каталога. */
  schema(input, options) {
    return callOperation(this, "schema.get", { ...input }, options);
  }
  /** Типы объектов сервера: тип, каталог, заголовок, число настраиваемых полей. */
  types(input = {}, options) {
    return callOperation(this, "schema.types", { ...input }, options);
  }
  rpc(input, options) {
    return this.call("rpc.call", { ...input }, options);
  }
  /** Функции библиотек сервера по странице: имя и параметры. Сами функции не вызываются. */
  listRpc(input = {}, options) {
    return callOperation(this, "rpc.list", { ...input }, options);
  }
  /** Параметры функции «библиотека.функция», с source:true — и её код. Функция не вызывается. */
  describeRpc(targetId, options = {}, callOptions) {
    return callOperation(this, "rpc.describe", { targetId, ...options }, callOptions);
  }
  execute(code, paramsOrOptions, options) {
    if (typeof code === "string") {
      return this.call(
        "execute.script",
        { code, ...paramsOrOptions ? { params: paramsOrOptions } : {} },
        options
      );
    }
    return this.call("execute.script", { ...code }, paramsOrOptions);
  }
  /**
   * Выполняет код SP-XML Script на сервере, кодируя RESULT на сервере через EncodeJson(RESULT),
   * и разбирает JSON на клиенте с сохранением типов number, boolean и null (64-битные ID по-прежнему
   * передавать строкой, например `doc.DocID + ''`, т.к. JSON.parse округляет целые больше 2^53−1).
   * Проверяет ES6 до отправки и сохраняет точные номера строк кода пользователя в ошибках; если ответ
   * больше outputLimitBytes, дочитывает его целиком. Нужно право execute, отката нет.
   */
  async executeJson(code, params, options) {
    return errorInFrontendTerms(
      await executeScriptJson(
        (id, args) => withRequestSignal(options?.signal, () => this.runtime.call(id, args)),
        code,
        params,
        {
          connection: clientConnection(this.runtime),
          ...options?.signal === void 0 ? {} : { signal: options.signal },
          readStoredHint: "Сохранённый ответ можно прочитать по resultId через client.readAllResult."
        }
      ),
      "sdk"
    );
  }
  /**
   * Запускает агента сервера в отдельном потоке и по умолчанию ждёт завершения (до waitTimeoutMs,
   * по умолчанию 120000 мс); нужно право execute. С wait:false возвращает threadId сразу (для
   * агентов на C# threadId может отсутствовать). При истечении waitTimeoutMs возвращает
   * AGENT_WAIT_TIMEOUT (mutationOutcome: confirmed), при сбое опроса — AGENT_STATUS_FAILED
   * (confirmed). Ошибки кода агента сервера — только в логе xhttp.
   */
  runAgent(input, options) {
    return callOperation(this, "agents.run", { ...input }, options);
  }
  /**
   * Список текущих и недавно завершённых запусков агентов сервера; фильтруется по id, threadId,
   * status и limit. С threadId и wait:true ждёт завершения запуска (при таймауте —
   * AGENT_WAIT_TIMEOUT). Право execute не требуется.
   */
  agentStatus(input = {}, options) {
    return callOperation(this, "agents.status", { ...input }, options);
  }
  /**
   * Останавливает выполняющегося агента сервера по threadId (roleUID определяется автоматически,
   * если не задан; при отсутствии работающего потока — AGENT_NOT_RUNNING с not_sent). Нужно право
   * write; уже сделанные изменения не откатываются.
   */
  cancelAgent(input, options) {
    return callOperation(this, "agents.cancel", { ...input }, options);
  }
  /**
   * Несколько операций одним вызовом; права проверяются для каждого шага. Не транзакция:
   * выполненные шаги не откатываются.
   */
  batch(input, options) {
    return callOperation(this, "runtime.batch", { ...input }, options);
  }
  /** Страница сохранённого результата: список — по элементам, текст — по символам. */
  readResult(input, options) {
    return this.call("results.read", { ...input }, options);
  }
  /**
   * Дочитывает сохранённый результат целиком без ручного цикла readResult: список, текст или
   * объект возвращаются в том же виде, в каком их отдала бы исходная операция без усечения.
   */
  async readAllResult(resultId, options) {
    return await readAllStoredJson(
      (offset) => this.readResult({ resultId, offset, limit: 65536, format: "json" }, options),
      resultId,
      {
        connection: clientConnection(this.runtime),
        ...options?.signal === void 0 ? {} : { signal: options.signal }
      }
    );
  }
  /** Записывает сохранённый результат целиком в файл на этом компьютере. */
  exportResult(input, options) {
    return callOperation(this, "results.export", { ...input }, options);
  }
  /** Загружает файл в папку загрузок сервера так же, как админка; нужно право write. */
  uploadFile(input, options) {
    return this.call("web.pages.uploadFile", { ...input }, options);
  }
  /**
   * Отправляет одну часть загрузки по частям; последняя часть собирает файл. Нужно право write.
   * Перед последней частью загруженное проверить чтением; после ошибки на последней части не повторять.
   */
  uploadChunk(input, options) {
    return this.call("web.pages.uploadChunk", { ...input }, options);
  }
  /** Просит сервер удалить части загрузки fileId; нужно право write. Удаление ответ не подтверждает. */
  clearUploadChunks(input, options) {
    return this.call("web.pages.clearUploadChunks", { ...input }, options);
  }
  /** Проверка WebSocket сервера: одно сообщение $hbt и ожидание $ok. */
  heartbeat(input = {}, options) {
    return this.call("web.websocket.heartbeat", { ...input }, options);
  }
  /** Логи сервера, сначала свежие. */
  listLogs(input = {}, options) {
    return callOperation(this, "logs.list", { ...input }, options);
  }
  /** Текст лога: конец файла или весь файл. */
  readLog(input, options) {
    return callOperation(this, "logs.read", { ...input }, options);
  }
  /** События лога по тексту, уровню или потоку; многострочное событие приходит целиком. */
  searchLogs(input, options) {
    return callOperation(this, "logs.search", { ...input }, options);
  }
  /**
   * События лога со всех страниц поиска по порядку; страницы листает сам (аналог queryRows).
   * Принимает имя типа лога без .log, фиксирует файл и expectedFingerprint, повторяет LOG_READ_UNAVAILABLE.
   */
  async *searchLogEvents(input, options) {
    const { maxRetries: rawRetries, retryDelayMs: rawDelay, ...searchInput } = input;
    const maxRetries = boundedInteger(rawRetries, 3, 10, "maxRetries");
    const retryDelayMs = boundedInteger(rawDelay, 2e3, 6e4, "retryDelayMs");
    const checkAborted = () => {
      if (options?.signal?.aborted) throw new HcmError("ABORTED", "Поиск по логу прерван.");
    };
    let args = searchInput;
    let pinnedFingerprint = searchInput.expectedFingerprint;
    let currentOffset = searchInput.offset ?? 0;
    for (; ; ) {
      let result;
      for (let attempt = 0; ; attempt++) {
        checkAborted();
        result = await this.searchLogs(args, options);
        if (result.ok || result.error.code !== "LOG_READ_UNAVAILABLE" || attempt >= maxRetries)
          break;
        await sleepAbortable(retryDelayMs, options?.signal);
      }
      const storedId = result.ok && result.meta.truncated ? storedResultId(result) : void 0;
      const page = storedId ? await readStoredPage(
        this,
        result,
        storedId,
        (v) => v !== null && typeof v === "object" && Array.isArray(v.events),
        options
      ) : unwrap(result);
      for (const event of page.events) {
        checkAborted();
        yield event;
      }
      if (page.nextOffset === void 0 || page.nextOffset <= currentOffset) return;
      pinnedFingerprint ??= page.fingerprint;
      currentOffset = page.nextOffset;
      args = {
        ...searchInput,
        file: page.file,
        offset: page.nextOffset,
        expectedFingerprint: pinnedFingerprint
      };
    }
  }
  /** Новые события лога с прошлого вызова: cursor из прошлого ответа. */
  followLog(input, options) {
    return callOperation(this, "logs.follow", { ...input }, options);
  }
  /** Закрывает сессию на сервере. После close методы отвечают ошибкой RUNTIME_CLOSED. */
  close() {
    return this.runtime.close();
  }
  /**
   * Вызывает action с этим клиентом и закрывает подключение ровно один раз — и после успеха,
   * и после ошибки. Как withHcmClient, но для уже созданного клиента.
   */
  use(action, options) {
    return scoped(this.runtime, () => action(this), options);
  }
};
function safeCleanupEvidence() {
  return new HcmError(
    "CLEANUP_FAILED",
    "Не удалось закрыть подключение после ошибки операции.",
    "Основная ошибка сохранена; запись без проверки её исхода не повторять."
  );
}
function getCleanupError(error) {
  if (error !== null && typeof error === "object" && "cleanupError" in error && error.cleanupError instanceof HcmError)
    return error.cleanupError;
  if (error instanceof AggregateError)
    return error.errors.find(
      (item) => item instanceof HcmError && item.code === "CLEANUP_FAILED"
    );
  return void 0;
}
async function scoped(runtime, action, options) {
  let value;
  let failed = false;
  let primary;
  try {
    value = await action();
  } catch (error) {
    failed = true;
    primary = error;
  }
  try {
    await runtime.close();
  } catch {
    if (!failed && value !== null && typeof value === "object" && "ok" in value && value.ok === false && "meta" in value && "error" in value && value.error !== null && typeof value.error === "object" && "code" in value.error && typeof value.error.code === "string" && "message" in value.error && typeof value.error.message === "string") {
      failed = true;
      primary = new HcmOperationError(value);
    }
    if (!failed) {
      const cleanupError2 = new HcmCleanupError(value);
      if (options?.onCleanupError) {
        await options.onCleanupError(cleanupError2, value);
        return value;
      }
      throw cleanupError2;
    }
    const cleanupError = safeCleanupEvidence();
    if (primary !== null && (typeof primary === "object" || typeof primary === "function") && Object.isExtensible(primary)) {
      try {
        Object.defineProperty(primary, "cleanupError", { value: cleanupError, enumerable: false });
      } catch {
        throw new AggregateError(
          [primary, cleanupError],
          "Операция не выполнена, и закрыть подключение не удалось."
        );
      }
    } else
      throw new AggregateError(
        [primary, cleanupError],
        "Операция не выполнена, и закрыть подключение не удалось."
      );
  }
  if (failed) throw primary;
  return value;
}
async function withHcmClient(config, action, options) {
  return new HcmClient(config).use(action, options);
}
export {
  HcmCleanupError,
  HcmClient,
  HcmError,
  HcmOperationError,
  HcmStoredResultError,
  describeHcmOperation2 as describeHcmOperation,
  getCleanupError,
  listHcmOperations,
  loadConfig,
  toDecimalId,
  toHexId,
  unwrap,
  withHcmClient
};
