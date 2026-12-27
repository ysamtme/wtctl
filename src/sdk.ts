import { describeHcmOperation as describeCatalogOperation } from "./catalog.js";
import { HcmRuntime } from "./runtime.js";
import type { RuntimePort } from "./runtime-port.js";
import type { ResultExportData, ResultExportInput } from "./results.js";
import type { CheckData } from "./self-check.js";
import { boundedInteger, HcmError } from "./errors.js";
import { errorInFrontendTerms, hcmErrorInFrontendTerms } from "./frontend-names.js";
import { sleepAbortable, withRequestSignal } from "./hcm-server.js";
import {
  executeScriptJson,
  localOperationFailure,
  readAllStoredJson,
  scriptStoredResultId,
  type AgentCancelData,
  type AgentRunData,
  type AgentStatusData,
  type ScriptData,
  type ScriptJsonData,
} from "./scripts.js";
import type { OperationData } from "./operations.js";
import {
  isMissingObjectMeta,
  type BatchDeletedObjectsData,
  type CreatedObjectData,
  type CreatePreviewData,
  type PatchPreviewData,
  type PatchedObjectData,
  type DeletedObjectData,
} from "./objects.js";
import type { ServerInfoInput, ServerInfoData } from "./server-info.js";
import type { FileExistsInput, FileExistsData, FileReadInput, FileReadData } from "./files.js";
import type { FileWriteInput, FileWriteData, FileDeleteInput, FileDeleteData } from "./files.js";
import type { FileListInput, FileListData, FileSaveInput, FileSaveData } from "./files.js";
import type { SchemaInput, SchemaResult, SchemaTypesInput, SchemaTypesResult } from "./schema.js";
import type {
  ConnectionConfig,
  OperationDefinition,
  OperationError,
  OperationFilter,
  OperationPage,
  OperationResult,
} from "./contracts.js";
import type { LogListInput, LogReadInput, LogSearchInput, LogFollowInput } from "./logs.js";
import type { LogEntry, LogFiles, LogMatches, LogNews, LogText } from "./log-output.js";
import type {
  RpcCatalogFilter,
  RpcCatalogPage,
  RpcDescribeOptions,
  RpcTargetDescription,
} from "./rpc-catalog.js";
import type { WebSocketHeartbeatInput, WebSocketHeartbeatData } from "./protocol/index.js";
import { parsePhysicalObjectId } from "./protocol/physical-documents.js";
import type {
  AgentStatusInput,
  BatchData,
  BatchInput,
  CancelAgentInput,
  ClearedUploadChunksData,
  ClearUploadChunksInput,
  CreateInput,
  DeleteManyInput,
  DeleteOptions,
  GetManyData,
  GetManyInput,
  GetOptions,
  HcmCallOptions,
  HcmData,
  HcmResult,
  HcmScopeOptions,
  LogSearchEventsInput,
  MissingDeletedObjectData,
  ObjectData,
  ObjectTarget,
  PatchOptions,
  QueryData,
  QueryInput,
  ResultPage,
  ResultReadInput,
  RpcAsyncData,
  RpcInput,
  RpcValueData,
  RunAgentInput,
  StatusData,
  UploadChunkInput,
  UploadedChunkData,
  UploadedFileData,
  UploadFileInput,
} from "./sdk-types.js";

export type {
  AgentStatusInput,
  BatchData,
  BatchInput,
  BatchStep,
  CancelAgentInput,
  ClearedUploadChunksData,
  ClearUploadChunksInput,
  CreateInput,
  DeleteManyInput,
  DeleteOptions,
  FilterCondition,
  FilterValue,
  GetManyData,
  GetManyInput,
  GetOptions,
  HcmCallOptions,
  HcmData,
  HcmResult,
  HcmScopeOptions,
  LogSearchEventsInput,
  MissingDeletedObjectData,
  ObjectData,
  ObjectTarget,
  PatchOperation,
  PatchOptions,
  QueryData,
  QueryInput,
  QueryOptions,
  ResultMeta,
  ResultPage,
  ResultReadInput,
  RpcArgument,
  RpcAsyncData,
  RpcInput,
  RpcTypedArgument,
  RpcValueData,
  RpcXmlArgument,
  RunAgentInput,
  StatusData,
  StoredResultData,
  UploadChunkInput,
  UploadedChunkData,
  UploadedFileData,
  UploadFileInput,
} from "./sdk-types.js";

/**
 * Готовый runtime для клиента: CLI и тесты отдают свой, не открывая вторую сессию.
 * @internal
 */
export interface HcmSdkRuntime extends Pick<
  RuntimePort,
  "listOperations" | "describe" | "call" | "close"
> {}

/**
 * Ошибка, которую бросает unwrap при ok:false: code, message, hint, details и mutationOutcome
 * взяты из error ответа.
 */
export class HcmOperationError extends HcmError {
  /** Ответ целиком, с частичными данными. В JSON ошибки не попадает. */
  declare readonly result: OperationResult;
  /** Ошибка закрытия подключения, если и оно не удалось; её же возвращает getCleanupError. */
  declare readonly cleanupError?: HcmError;
  declare private readonly operationError: OperationError | undefined;
  constructor(result: OperationResult, operationError: OperationError | undefined = result.error) {
    super(
      operationError?.code ?? "OPERATION_FAILED",
      operationError?.message ?? "Операция не выполнена.",
      operationError?.hint,
      operationError?.details,
      operationError?.mutationOutcome,
    );
    Object.defineProperty(this, "result", { value: result, enumerable: false });
    Object.defineProperty(this, "operationError", { value: operationError, enumerable: false });
  }
  /** error ответа, как его вернула операция. */
  override toJSON(): OperationError {
    return this.operationError ?? super.toJSON();
  }
}

/**
 * Ответ больше outputLimitBytes и сохранён локально; unwrap бросает эту ошибку, чтобы начало данных
 * нельзя было принять за все данные. Код RESULT_STORED.
 */
export class HcmStoredResultError extends HcmOperationError {
  /** ID сохранённого результата: его читают readAllResult, readResult и exportResult. */
  readonly resultId: string;
  constructor(result: OperationResult, resultId: string) {
    super(result, {
      code: "RESULT_STORED",
      message: "Результат сохранён локально; в data.preview только начало данных.",
      hint:
        "Ответ больше outputLimitBytes. Дочитать целиком — client.readAllResult(resultId), " +
        "прочитать частями — client.readResult({ resultId }), " +
        "сохранить в файл — client.exportResult({ resultId, path }). " +
        "Поднять предел — loadConfig({ settings: { outputLimitBytes } }).",
      retryable: false,
      details: { resultId },
    });
    this.resultId = resultId;
  }
}

/**
 * Операция в withHcmClient или use выполнена, но подключение не закрылось. Код CLEANUP_FAILED.
 * Результат операции — в value; повторять её не нужно.
 */
export class HcmCleanupError<T = unknown> extends HcmError {
  /** Что вернула функция, переданная в withHcmClient или use. */
  declare readonly value: T;
  constructor(value: T) {
    super(
      "CLEANUP_FAILED",
      "Операция завершилась, но закрыть подключение не удалось.",
      "Результат сохранён в error.value. Операцию из-за ошибки закрытия не повторять.",
      { operationSucceeded: true },
      undefined,
    );
    Object.defineProperty(this, "value", { value, enumerable: false });
  }
}

function parseSdkObjectId(id: string): bigint {
  try {
    return parsePhysicalObjectId(id);
  } catch (error) {
    throw new HcmError(
      "INVALID_ARGUMENT",
      error instanceof Error ? error.message : "ID объекта записан неверно.",
      'ID передаётся строкой: "0x65D0B9F8F3D6EBB9" или "7336568271880514489".',
      { path: "id" },
    );
  }
}

/**
 * Переводит 64-битный ID объекта из 0x… или десятичной строки в каноническую десятичную запись.
 * Некорректный ввод отклоняется с HcmError INVALID_ARGUMENT.
 */
export function toDecimalId(id: string): string {
  return parseSdkObjectId(id).toString(10);
}

/**
 * Переводит 64-битный ID объекта из десятичной строки или 0x… в каноническую запись 0x… из 16
 * заглавных шестнадцатеричных цифр. Некорректный ввод отклоняется с HcmError INVALID_ARGUMENT.
 */
export function toHexId(id: string): string {
  return `0x${parseSdkObjectId(id).toString(16).toUpperCase().padStart(16, "0")}`;
}

/**
 * Описание операции по ID, без подключения к серверу: то же, что client.describe. Неизвестный
 * ID — HcmError UNKNOWN_OPERATION.
 */
export function describeHcmOperation(id: string): OperationDefinition {
  try {
    return describeCatalogOperation(id);
  } catch (error) {
    if (error instanceof HcmError) throw hcmErrorInFrontendTerms(error, "sdk");
    throw error;
  }
}

const clientConnection = (runtime: HcmSdkRuntime): string =>
  runtime instanceof HcmRuntime ? runtime.config.name : "default";

const localFailure = <T>(
  operationId: string,
  connection: string,
  startedAt: number,
  error: OperationError,
): HcmResult<T> => localOperationFailure(operationId, connection, startedAt, error) as HcmResult<T>;

const storedResultId = scriptStoredResultId;

async function readStoredPage<T>(
  client: HcmClient,
  result: OperationResult,
  resultId: string,
  check: (value: unknown) => value is T,
  options?: HcmCallOptions,
): Promise<T> {
  const full = await client.readAllResult<unknown>(resultId, options);
  if (!full.ok && full.error.code === "ABORTED") throw new HcmOperationError(full);
  if (!full.ok || full.meta.truncated || !check(full.data))
    throw new HcmStoredResultError(result, resultId);
  return full.data;
}

/**
 * data ответа. Бросает HcmOperationError при ok:false и HcmStoredResultError, если ответ сохранён
 * локально (meta.truncated).
 */
export function unwrap<T>(result: HcmResult<T>): T;
/** data ответа любой операции; бросает так же, как для HcmResult. */
export function unwrap<T = unknown>(result: OperationResult): T;
export function unwrap<T = unknown>(result: OperationResult): T {
  if (!result.ok) throw new HcmOperationError(result);
  if (result.meta.truncated === true) {
    const resultId = storedResultId(result);
    if (resultId) throw new HcmStoredResultError(result, resultId);
    throw new HcmOperationError(result, {
      code: "RESULT_TRUNCATED",
      message: "Полный результат отсутствует в ответе.",
      hint: "Проверить meta и настройку outputLimitBytes; в data.preview только начало данных.",
      retryable: false,
    });
  }
  return result.data as T;
}

/** Вызов основной операции: тип данных берётся у её обработчика, объявленный тип метода должен ему подходить. */
function callOperation<Id extends keyof OperationData>(
  client: HcmClient,
  id: Id,
  args: HcmData = {},
  options?: HcmCallOptions,
): Promise<HcmResult<OperationData[Id]>> {
  return client.call<OperationData[Id]>(id, args, options);
}

/**
 * Клиент сервера по одному подключению. Каждый метод — операция клиента: ответ, права и исходы
 * записи те же, что у call, CLI и MCP-сервера. Методы не бросают при отказе сервера: ответ
 * приходит с ok:false, data достаёт unwrap. Подключение закрывает close или сам withHcmClient.
 */
export class HcmClient {
  /** @internal */
  readonly runtime: HcmSdkRuntime;
  /** Клиент по подключению из loadConfig; сессия на сервере открывается при первом вызове. */
  constructor(config: ConnectionConfig);
  /** @internal */
  constructor(runtime: HcmSdkRuntime);
  constructor(connection: ConnectionConfig | HcmSdkRuntime) {
    this.runtime = "call" in connection ? connection : new HcmRuntime(connection);
  }
  /** Операции клиента, по странице: поиск по словам, теме, группе, эффекту. Сервер не вызывается. */
  listOperations(filter?: OperationFilter): OperationPage {
    return this.runtime.listOperations(filter);
  }
  /** Описание операции по ID со схемой аргументов; неизвестный ID — HcmError UNKNOWN_OPERATION. */
  describe(id: string): OperationDefinition {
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
  call<T = unknown>(
    id: string,
    args: HcmData = {},
    options?: HcmCallOptions,
  ): Promise<HcmResult<T>> {
    return withRequestSignal(options?.signal, async () =>
      errorInFrontendTerms(await this.runtime.call(id, args), "sdk"),
    ) as Promise<HcmResult<T>>;
  }
  // Методы с параметром-типом и методы на низкоуровневые операции зовут this.call: тип ответа
  // здесь утверждается, обработчик общий и не знает типа вызывающего.
  /** Несколько объектов за один вызов, до 100; у непрочитанного объекта в его элементе стоит error. */
  getMany<T extends object = HcmData>(
    input: GetManyInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<GetManyData<T>>> {
    return this.call("objects.get", { ...input }, options);
  }
  /** Связь с сервером: версия сервера, база данных (database), userId и права подключения. Ничего не меняет. */
  status(options?: HcmCallOptions): Promise<HcmResult<StatusData>> {
    return callOperation(this, "runtime.status", {}, options);
  }
  /**
   * Проверка подключения по шагам: вход, версия, запрос, документ, схема, библиотеки, логи, портал;
   * при праве execute — ещё код на сервере. Запись не проверяется.
   */
  check(options?: HcmCallOptions): Promise<HcmResult<CheckData>> {
    return callOperation(this, "runtime.check", {}, options);
  }
  /** Сведения о сервере, которые он отдаёт админке при запуске: версия, ОС, база, папки. */
  serverInfo(
    input: ServerInfoInput = {},
    options?: HcmCallOptions,
  ): Promise<HcmResult<ServerInfoData>> {
    return callOperation(this, "server.info", { ...input }, options);
  }
  /** Есть ли файл или папка по адресу x-local://…; о содержимом и правах ответ ничего не говорит. */
  fileExists(input: FileExistsInput, options?: HcmCallOptions): Promise<HcmResult<FileExistsData>> {
    return callOperation(this, "files.exists", { ...input }, options);
  }
  /** Сохраняет файл сервера на этот компьютер байт в байт, любого размера. */
  readFile(input: FileSaveInput, options?: HcmCallOptions): Promise<HcmResult<FileSaveData>>;
  /** Файл по адресу сервера: text, если это текст в UTF-8, иначе base64. */
  readFile(input: FileReadInput, options?: HcmCallOptions): Promise<HcmResult<FileReadData>>;
  /** Аргумент, собранный заранее как FileReadInput или FileSaveInput: ответ — FileReadData или FileSaveData. */
  readFile(
    input: FileReadInput | FileSaveInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<FileReadData | FileSaveData>>;
  readFile(
    input: FileReadInput | FileSaveInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<FileReadData | FileSaveData>> {
    return callOperation(this, "files.read", { ...input }, options);
  }
  /** Один уровень папки сервера: файлы с размером и вложенные папки. Нужно право execute. */
  listFiles(input: FileListInput, options?: HcmCallOptions): Promise<HcmResult<FileListData>> {
    return callOperation(this, "files.list", { ...input }, options);
  }
  /**
   * Записывает файл по адресу x-local://… целиком из text, base64 или файла на диске (file) и сверяет
   * записанное; папки сервер создаёт сам. Нужно право write, в папку кода (wt, wtv, custom…) — ещё
   * execute.
   */
  writeFile(input: FileWriteInput, options?: HcmCallOptions): Promise<HcmResult<FileWriteData>> {
    return callOperation(this, "files.write", { ...input }, options);
  }
  /** Удаляет файл по адресу x-local://…. Нужно право write, в папке кода — ещё execute. */
  deleteFile(input: FileDeleteInput, options?: HcmCallOptions): Promise<HcmResult<FileDeleteData>> {
    return callOperation(this, "files.delete", { ...input }, options);
  }
  /**
   * Одна страница поиска: в каталоге по условиям или запросом XQuery (ему нужно право execute).
   * Дальше — startPosition: nextStartPosition; все страницы сразу перебирает queryRows.
   */
  query<T = HcmData>(
    input: QueryInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<QueryData<T>>> {
    return this.call("runtime.query", { ...input }, options);
  }
  /**
   * Строки каталога или запроса XQuery со всех страниц по порядку; страницы листает сам.
   * Аргументы те же, что у query. Страницу, которая не поместилась в outputLimitBytes и
   * сохранилась локально, дочитывает через readAllResult. Неполная страница (incomplete) —
   * ошибка QUERY_INCOMPLETE после её строк.
   */
  async *queryRows<T = HcmData>(
    input: QueryInput,
    options?: HcmCallOptions,
  ): AsyncGenerator<T, void, undefined> {
    let args: QueryInput = input;
    for (;;) {
      const result = await this.query<T>(args, options);
      const storedId = result.ok && result.meta.truncated ? storedResultId(result) : undefined;
      const page = storedId
        ? await readStoredPage<QueryData<T>>(
            this,
            result,
            storedId,
            (value): value is QueryData<T> =>
              value !== null &&
              typeof value === "object" &&
              Array.isArray((value as { items?: unknown }).items),
            options,
          )
        : unwrap(result);
      yield* page.items;
      if (page.incomplete)
        throw new HcmOperationError(result, {
          code: "QUERY_INCOMPLETE",
          message: "Страница запроса неполная: строки после неё не прочитаны.",
          ...(page.hint === undefined ? {} : { hint: page.hint }),
          retryable: false,
        });
      if (page.nextStartPosition === undefined) return;
      args = { ...input, startPosition: page.nextStartPosition };
    }
  }
  /** Документ объекта по id или url; fields — только эти поля верхнего уровня. */
  get<T extends object = HcmData>(
    input: ObjectTarget & GetOptions,
    options?: HcmCallOptions,
  ): Promise<HcmResult<ObjectData<T>>> {
    return this.call("objects.get", { ...input }, options);
  }
  /** Предпросмотр создания: проверяет тип, поля, форму и базу без записи; право write не требуется. */
  create(
    input: CreateInput<object> & {
      /** Проверить без создания. */
      readonly preview: true;
    },
    options?: HcmCallOptions,
  ): Promise<HcmResult<CreatePreviewData>>;
  /**
   * Создаёт объект; ID выдаёт сервер, после записи объект перечитывается и сверяется. Нужно право
   * write. Обработчики, которые админка выполняет при создании, не запускаются.
   */
  create(
    input: CreateInput<object> & {
      /** Создать объект (по умолчанию false). */
      readonly preview?: false;
    },
    options?: HcmCallOptions,
  ): Promise<HcmResult<CreatedObjectData>>;
  /** Создаёт объект или проверяет поля при preview:true (возвращает CreatePreviewData). */
  create(
    input: CreateInput<object>,
    options?: HcmCallOptions,
  ): Promise<HcmResult<CreatedObjectData | CreatePreviewData>>;
  create(
    input: CreateInput<object>,
    options?: HcmCallOptions,
  ): Promise<HcmResult<CreatedObjectData | CreatePreviewData>> {
    return callOperation(this, "objects.create", { ...input }, options);
  }
  /** Предпросмотр правки полей объекта без записи на сервер; право write не требуется. */
  patch(
    input: ObjectTarget &
      PatchOptions & {
        /** Показать изменения без записи. */
        readonly preview: true;
      },
    options?: HcmCallOptions,
  ): Promise<HcmResult<PatchPreviewData>>;
  /**
   * Меняет поля объекта, остальное содержимое документа сохраняется. Нужно право write.
   * С preview:true или правкой без изменений ничего не записывает: ответ — PatchPreviewData.
   */
  patch(
    input: ObjectTarget & PatchOptions,
    options?: HcmCallOptions,
  ): Promise<HcmResult<PatchedObjectData | PatchPreviewData>>;
  patch(
    input: ObjectTarget & PatchOptions,
    options?: HcmCallOptions,
  ): Promise<HcmResult<PatchedObjectData | PatchPreviewData>> {
    return callOperation(this, "objects.patch", { ...input }, options);
  }
  /** Пакетно удаляет до 100 объектов по ID безвозвратно (permanent:true, право write). */
  delete(
    input: DeleteManyInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<BatchDeletedObjectsData>>;
  /** Удаляет объект безвозвратно; с ignoreMissing:true отсутствие объекта до удаления возвращает MissingDeletedObjectData. */
  delete(
    input: ObjectTarget &
      DeleteOptions & {
        /** Не считать ошибкой отсутствие объекта до удаления. */
        readonly ignoreMissing: true;
      },
    options?: HcmCallOptions,
  ): Promise<HcmResult<DeletedObjectData | MissingDeletedObjectData>>;
  /** Удаляет документ объекта безвозвратно; нужны permanent:true и право write. */
  delete(
    input: ObjectTarget &
      DeleteOptions & {
        /** Отказывать при отсутствии объекта (по умолчанию false). */
        readonly ignoreMissing?: false;
      },
    options?: HcmCallOptions,
  ): Promise<HcmResult<DeletedObjectData>>;
  /** Удаляет один или несколько объектов безвозвратно; нужны permanent:true и право write. */
  delete(
    input: (ObjectTarget & DeleteOptions) | DeleteManyInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<DeletedObjectData | MissingDeletedObjectData | BatchDeletedObjectsData>>;
  async delete(
    input: (ObjectTarget & DeleteOptions) | DeleteManyInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<DeletedObjectData | MissingDeletedObjectData | BatchDeletedObjectsData>> {
    const invalid = (message: string) =>
      localFailure<never>("objects.delete", clientConnection(this.runtime), performance.now(), {
        code: "INVALID_ARGUMENT",
        message,
        retryable: false,
        mutationOutcome: "not_sent",
        details: { path: "ignoreMissing" },
      });
    if ("ids" in input && input.ids !== undefined) {
      if ((input as { ignoreMissing?: unknown }).ignoreMissing !== undefined)
        return invalid("ignoreMissing не задаётся вместе с ids.");
      return callOperation(this, "objects.delete", { ...input }, options) as Promise<
        HcmResult<BatchDeletedObjectsData>
      >;
    }
    const { ignoreMissing, ...rest } = input as ObjectTarget & DeleteOptions;
    if (ignoreMissing !== undefined && typeof ignoreMissing !== "boolean")
      return invalid("ignoreMissing: нужно true или false.");
    const result = (await callOperation(
      this,
      "objects.delete",
      { ...rest },
      options,
    )) as HcmResult<DeletedObjectData>;
    const isMissing =
      ignoreMissing === true &&
      !result.ok &&
      result.error.mutationOutcome === "not_sent" &&
      (this.runtime instanceof HcmRuntime
        ? isMissingObjectMeta(result.meta)
        : (result.error.code === "PLATFORM_SOAP-FAULT" || result.error.code === "PLATFORM_HTTP") &&
          result.error.details?.status === 500);
    if (!isMissing) return result;
    return {
      ok: true,
      data: {
        missing: true,
        ...(rest.id === undefined ? {} : { id: rest.id }),
        ...(rest.url === undefined ? {} : { url: rest.url }),
        mutationOutcome: "not_sent",
      },
      meta: {
        operationId: result.meta.operationId,
        connection: result.meta.connection,
        durationMs: result.meta.durationMs,
      },
    };
  }
  /** Поля типа объекта по странице: свои, унаследованные, настраиваемые и поля каталога. */
  schema(input: SchemaInput, options?: HcmCallOptions): Promise<HcmResult<SchemaResult>> {
    return callOperation(this, "schema.get", { ...input }, options);
  }
  /** Типы объектов сервера: тип, каталог, заголовок, число настраиваемых полей. */
  types(
    input: SchemaTypesInput = {},
    options?: HcmCallOptions,
  ): Promise<HcmResult<SchemaTypesResult>> {
    return callOperation(this, "schema.types", { ...input }, options);
  }
  /** Запускает функцию библиотеки сервера фоновой задачей; в ответе TrackingID. Нужно право execute. */
  rpc(
    input: RpcInput & {
      /** Запустить фоновой задачей. */
      readonly async: true;
    },
    options?: HcmCallOptions,
  ): Promise<HcmResult<RpcAsyncData>>;
  /** Вызывает функцию библиотеки сервера синхронно; типизированное значение приходит в data.value (нетипизированный XML — сырым ответом сервера). Нужно право execute; функция может менять данные. */
  rpc<T = unknown>(
    input: RpcInput & {
      /** Выполнить синхронно (по умолчанию false). */
      readonly async?: false;
    },
    options?: HcmCallOptions,
  ): Promise<HcmResult<RpcValueData<T>>>;
  /** Вызывает функцию библиотеки сервера синхронно или фоновой задачей по полю async. Нужно право execute. */
  rpc<T = unknown>(
    input: RpcInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<RpcValueData<T> | RpcAsyncData>>;
  rpc<T = unknown>(
    input: RpcInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<RpcValueData<T> | RpcAsyncData>> {
    return this.call("rpc.call", { ...input }, options);
  }
  /** Функции библиотек сервера по странице: имя и параметры. Сами функции не вызываются. */
  listRpc(
    input: RpcCatalogFilter = {},
    options?: HcmCallOptions,
  ): Promise<HcmResult<RpcCatalogPage>> {
    return callOperation(this, "rpc.list", { ...input }, options);
  }
  /** Параметры функции «библиотека.функция», с source:true — и её код. Функция не вызывается. */
  describeRpc(
    targetId: string,
    options: RpcDescribeOptions = {},
    callOptions?: HcmCallOptions,
  ): Promise<HcmResult<RpcTargetDescription>> {
    return callOperation(this, "rpc.describe", { targetId, ...options }, callOptions);
  }
  /**
   * Выполняет код SP-XML Script на сервере; нужно право execute, отката нет. Код присваивает
   * массив переменной RESULT, params доступен в коде как PARAMS.
   */
  execute<T = unknown>(
    code: string,
    params?: object,
    options?: HcmCallOptions,
  ): Promise<HcmResult<ScriptData<T>>>;
  /**
   * Выполняет код SP-XML Script на сервере с аргументами одним объектом {code, params};
   * нужно право execute, отката нет.
   */
  execute<T = unknown>(
    input: {
      /** Код SP-XML Script. */
      code: string;
      /** Параметры: в коде переменная PARAMS. */
      params?: object;
    },
    options?: HcmCallOptions,
  ): Promise<HcmResult<ScriptData<T>>>;
  /** Выполняет код SP-XML Script на сервере: принимает строку или объект {code, params}. */
  execute<T = unknown>(
    code:
      | string
      | {
          /** Код SP-XML Script. */
          code: string;
          /** Параметры: в коде переменная PARAMS. */
          params?: object;
        },
    paramsOrOptions?: object,
    options?: HcmCallOptions,
  ): Promise<HcmResult<ScriptData<T>>>;
  execute<T = unknown>(
    code:
      | string
      | {
          code: string;
          params?: object;
        },
    paramsOrOptions?: object,
    options?: HcmCallOptions,
  ): Promise<HcmResult<ScriptData<T>>> {
    if (typeof code === "string") {
      return this.call(
        "execute.script",
        { code, ...(paramsOrOptions ? { params: paramsOrOptions } : {}) },
        options,
      );
    }
    return this.call("execute.script", { ...code }, paramsOrOptions as HcmCallOptions | undefined);
  }
  /**
   * Выполняет код SP-XML Script на сервере, кодируя RESULT на сервере через EncodeJson(RESULT),
   * и разбирает JSON на клиенте с сохранением типов number, boolean и null (64-битные ID по-прежнему
   * передавать строкой, например `doc.DocID + ''`, т.к. JSON.parse округляет целые больше 2^53−1).
   * Проверяет ES6 до отправки и сохраняет точные номера строк кода пользователя в ошибках; если ответ
   * больше outputLimitBytes, дочитывает его целиком. Нужно право execute, отката нет.
   */
  async executeJson<T = unknown>(
    code: string,
    params?: object,
    options?: HcmCallOptions,
  ): Promise<HcmResult<ScriptJsonData<T>>> {
    return errorInFrontendTerms(
      await executeScriptJson(
        (id, args) => withRequestSignal(options?.signal, () => this.runtime.call(id, args)),
        code,
        params,
        {
          connection: clientConnection(this.runtime),
          ...(options?.signal === undefined ? {} : { signal: options.signal }),
          readStoredHint:
            "Сохранённый ответ можно прочитать по resultId через client.readAllResult.",
        },
      ),
      "sdk",
    ) as HcmResult<ScriptJsonData<T>>;
  }
  /**
   * Запускает агента сервера в отдельном потоке и по умолчанию ждёт завершения (до waitTimeoutMs,
   * по умолчанию 120000 мс); нужно право execute. С wait:false возвращает threadId сразу (для
   * агентов на C# threadId может отсутствовать). При истечении waitTimeoutMs возвращает
   * AGENT_WAIT_TIMEOUT (mutationOutcome: confirmed), при сбое опроса — AGENT_STATUS_FAILED
   * (confirmed). Ошибки кода агента сервера — только в логе xhttp.
   */
  runAgent(input: RunAgentInput, options?: HcmCallOptions): Promise<HcmResult<AgentRunData>> {
    return callOperation(this, "agents.run", { ...input }, options);
  }
  /**
   * Список текущих и недавно завершённых запусков агентов сервера; фильтруется по id, threadId,
   * status и limit. С threadId и wait:true ждёт завершения запуска (при таймауте —
   * AGENT_WAIT_TIMEOUT). Право execute не требуется.
   */
  agentStatus(
    input: AgentStatusInput = {},
    options?: HcmCallOptions,
  ): Promise<HcmResult<AgentStatusData>> {
    return callOperation(this, "agents.status", { ...input }, options);
  }
  /**
   * Останавливает выполняющегося агента сервера по threadId (roleUID определяется автоматически,
   * если не задан; при отсутствии работающего потока — AGENT_NOT_RUNNING с not_sent). Нужно право
   * write; уже сделанные изменения не откатываются.
   */
  cancelAgent(
    input: CancelAgentInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<AgentCancelData>> {
    return callOperation(this, "agents.cancel", { ...input }, options);
  }
  /**
   * Несколько операций одним вызовом; права проверяются для каждого шага. Не транзакция:
   * выполненные шаги не откатываются.
   */
  batch(input: BatchInput, options?: HcmCallOptions): Promise<HcmResult<BatchData>> {
    return callOperation(this, "runtime.batch", { ...input }, options);
  }
  /** Страница сохранённого результата: список — по элементам, текст — по символам. */
  readResult<T = unknown>(
    input: ResultReadInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<ResultPage<T>>> {
    return this.call("results.read", { ...input }, options);
  }
  /**
   * Дочитывает сохранённый результат целиком без ручного цикла readResult: список, текст или
   * объект возвращаются в том же виде, в каком их отдала бы исходная операция без усечения.
   */
  async readAllResult<T = unknown>(
    resultId: string,
    options?: HcmCallOptions,
  ): Promise<HcmResult<T>> {
    return (await readAllStoredJson(
      (offset) => this.readResult({ resultId, offset, limit: 65536, format: "json" }, options),
      resultId,
      {
        connection: clientConnection(this.runtime),
        ...(options?.signal === undefined ? {} : { signal: options.signal }),
      },
    )) as HcmResult<T>;
  }
  /** Записывает сохранённый результат целиком в файл на этом компьютере. */
  exportResult(
    input: ResultExportInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<ResultExportData>> {
    return callOperation(this, "results.export", { ...input }, options);
  }
  /** Загружает файл в папку загрузок сервера так же, как админка; нужно право write. */
  uploadFile(
    input: UploadFileInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<UploadedFileData>> {
    return this.call("web.pages.uploadFile", { ...input }, options);
  }
  /**
   * Отправляет одну часть загрузки по частям; последняя часть собирает файл. Нужно право write.
   * Перед последней частью загруженное проверить чтением; после ошибки на последней части не повторять.
   */
  uploadChunk(
    input: UploadChunkInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<UploadedChunkData>> {
    return this.call("web.pages.uploadChunk", { ...input }, options);
  }
  /** Просит сервер удалить части загрузки fileId; нужно право write. Удаление ответ не подтверждает. */
  clearUploadChunks(
    input: ClearUploadChunksInput,
    options?: HcmCallOptions,
  ): Promise<HcmResult<ClearedUploadChunksData>> {
    return this.call("web.pages.clearUploadChunks", { ...input }, options);
  }
  /** Проверка WebSocket сервера: одно сообщение $hbt и ожидание $ok. */
  heartbeat(
    input: WebSocketHeartbeatInput = {},
    options?: HcmCallOptions,
  ): Promise<HcmResult<WebSocketHeartbeatData>> {
    return this.call("web.websocket.heartbeat", { ...input }, options);
  }
  /** Логи сервера, сначала свежие. */
  listLogs(input: LogListInput = {}, options?: HcmCallOptions): Promise<HcmResult<LogFiles>> {
    return callOperation(this, "logs.list", { ...input }, options);
  }
  /** Текст лога: конец файла или весь файл. */
  readLog(input: LogReadInput, options?: HcmCallOptions): Promise<HcmResult<LogText>> {
    return callOperation(this, "logs.read", { ...input }, options);
  }
  /** События лога по тексту, уровню или потоку; многострочное событие приходит целиком. */
  searchLogs(input: LogSearchInput, options?: HcmCallOptions): Promise<HcmResult<LogMatches>> {
    return callOperation(this, "logs.search", { ...input }, options);
  }
  /**
   * События лога со всех страниц поиска по порядку; страницы листает сам (аналог queryRows).
   * Принимает имя типа лога без .log, фиксирует файл и expectedFingerprint, повторяет LOG_READ_UNAVAILABLE.
   */
  async *searchLogEvents(
    input: LogSearchEventsInput,
    options?: HcmCallOptions,
  ): AsyncGenerator<LogEntry, void, undefined> {
    const { maxRetries: rawRetries, retryDelayMs: rawDelay, ...searchInput } = input;
    const maxRetries = boundedInteger(rawRetries, 3, 10, "maxRetries");
    const retryDelayMs = boundedInteger(rawDelay, 2000, 60_000, "retryDelayMs");
    const checkAborted = () => {
      if (options?.signal?.aborted) throw new HcmError("ABORTED", "Поиск по логу прерван.");
    };
    let args: LogSearchInput = searchInput;
    let pinnedFingerprint = searchInput.expectedFingerprint;
    let currentOffset = searchInput.offset ?? 0;
    for (;;) {
      let result!: HcmResult<LogMatches>;
      for (let attempt = 0; ; attempt++) {
        checkAborted();
        result = await this.searchLogs(args, options);
        if (result.ok || result.error.code !== "LOG_READ_UNAVAILABLE" || attempt >= maxRetries)
          break;
        await sleepAbortable(retryDelayMs, options?.signal);
      }
      const storedId = result.ok && result.meta.truncated ? storedResultId(result) : undefined;
      const page = storedId
        ? await readStoredPage<LogMatches>(
            this,
            result,
            storedId,
            (v): v is LogMatches =>
              v !== null &&
              typeof v === "object" &&
              Array.isArray((v as { events?: unknown }).events),
            options,
          )
        : unwrap(result);
      for (const event of page.events) {
        checkAborted();
        yield event;
      }
      if (page.nextOffset === undefined || page.nextOffset <= currentOffset) return;
      pinnedFingerprint ??= page.fingerprint;
      currentOffset = page.nextOffset;
      args = {
        ...searchInput,
        file: page.file,
        offset: page.nextOffset,
        expectedFingerprint: pinnedFingerprint,
      };
    }
  }
  /** Новые события лога с прошлого вызова: cursor из прошлого ответа. */
  followLog(input: LogFollowInput, options?: HcmCallOptions): Promise<HcmResult<LogNews>> {
    return callOperation(this, "logs.follow", { ...input }, options);
  }
  /** Закрывает сессию на сервере. После close методы отвечают ошибкой RUNTIME_CLOSED. */
  close(): Promise<void> {
    return this.runtime.close();
  }
  /**
   * Вызывает action с этим клиентом и закрывает подключение ровно один раз — и после успеха,
   * и после ошибки. Как withHcmClient, но для уже созданного клиента.
   */
  use<T>(action: (client: HcmClient) => Promise<T>, options?: HcmScopeOptions<T>): Promise<T> {
    return scoped(this.runtime, () => action(this), options);
  }
}

function safeCleanupEvidence(): HcmError {
  return new HcmError(
    "CLEANUP_FAILED",
    "Не удалось закрыть подключение после ошибки операции.",
    "Основная ошибка сохранена; запись без проверки её исхода не повторять.",
  );
}
/**
 * Ошибка закрытия подключения, если withHcmClient или use не смогли закрыть его после ошибки
 * операции; иначе undefined. Пойманная ошибка при этом — ошибка операции.
 */
export function getCleanupError(error: unknown): HcmError | undefined {
  if (
    error !== null &&
    typeof error === "object" &&
    "cleanupError" in error &&
    error.cleanupError instanceof HcmError
  )
    return error.cleanupError;
  if (error instanceof AggregateError)
    return error.errors.find(
      (item: unknown) => item instanceof HcmError && item.code === "CLEANUP_FAILED",
    ) as HcmError | undefined;
  return undefined;
}
async function scoped<T>(
  runtime: Pick<HcmSdkRuntime, "close">,
  action: () => Promise<T>,
  options?: HcmScopeOptions<T>,
): Promise<T> {
  let value!: T;
  let failed = false;
  let primary: unknown;
  try {
    value = await action();
  } catch (error) {
    failed = true;
    primary = error;
  }
  try {
    await runtime.close();
  } catch {
    // Вызывающий может намеренно вернуть ответ с ошибкой вместо unwrap().
    // При последующем сбое очистки сохраняется этот первичный сбой операции.
    if (
      !failed &&
      value !== null &&
      typeof value === "object" &&
      "ok" in value &&
      value.ok === false &&
      "meta" in value &&
      "error" in value &&
      value.error !== null &&
      typeof value.error === "object" &&
      "code" in value.error &&
      typeof value.error.code === "string" &&
      "message" in value.error &&
      typeof value.error.message === "string"
    ) {
      failed = true;
      primary = new HcmOperationError(value as unknown as OperationResult);
    }
    if (!failed) {
      const cleanupError = new HcmCleanupError(value);
      if (options?.onCleanupError) {
        await options.onCleanupError(cleanupError, value);
        return value;
      }
      throw cleanupError;
    }
    const cleanupError = safeCleanupEvidence();
    if (
      primary !== null &&
      (typeof primary === "object" || typeof primary === "function") &&
      Object.isExtensible(primary)
    ) {
      try {
        Object.defineProperty(primary, "cleanupError", { value: cleanupError, enumerable: false });
      } catch {
        throw new AggregateError(
          [primary, cleanupError],
          "Операция не выполнена, и закрыть подключение не удалось.",
        );
      }
    } else
      throw new AggregateError(
        [primary, cleanupError],
        "Операция не выполнена, и закрыть подключение не удалось.",
      );
  }
  if (failed) throw primary;
  return value;
}
/**
 * Создаёт клиент по подключению, вызывает action и закрывает подключение — и после успеха, и после
 * ошибки. Возвращает то, что вернул action. Права — те, что заданы в подключении.
 */
export async function withHcmClient<T>(
  config: ConnectionConfig,
  action: (client: HcmClient) => Promise<T>,
  options?: HcmScopeOptions<T>,
): Promise<T> {
  return new HcmClient(config).use(action, options);
}
