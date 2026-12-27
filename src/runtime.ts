import { operations, operationDefinition, operationSpec } from "./operations.js";
import type { Operation, OperationCall, OperationContext } from "./operation.js";
import { listHcmOperations, describeHcmOperation, operationEffect } from "./catalog.js";
import { NativeGateway, WsHcmApiError } from "./native/index.js";
import { trustedGatewayPort } from "./native/gateway.js";
import { validate } from "./native/validation.js";
import { HcmError, inputObject, requiredString } from "./errors.js";
import { LOCAL_LIMITS, permissionHint } from "./config.js";
import { SchemaReader } from "./schema.js";
import { ResultStore } from "./results.js";
import { LogReader } from "./logs.js";
import { RpcCatalog } from "./rpc-catalog.js";
import { ServerFiles } from "./files.js";
import { ServerObjects, isMissingLoadError, markMissingObjectMeta } from "./objects.js";
import { HcmServer, withRequestSignal, type ServerPort } from "./hcm-server.js";
import { WriteOutcome } from "./write-outcome.js";
import { ReplyPacker } from "./reply.js";
import { parsePhysicalDocumentId } from "./protocol/physical-documents.js";
import { queryPage } from "./query.js";
import type { RuntimePort } from "./runtime-port.js";
import type {
  ConnectionConfig,
  OperationDefinition,
  OperationEffect,
  OperationFilter,
  OperationPage,
  OperationResult,
} from "./contracts.js";

const MAX_DOC_TYPE_PAGES = 50;

/** Постранично читает заголовки пользовательских типов (doc_types); неполный ответ отклоняет, чтобы не кэшировать усечение. */
async function readDocTypeTitles(server: HcmServer): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  let startPos = 0;
  for (let pageIndex = 0; pageIndex < MAX_DOC_TYPE_PAGES; pageIndex++) {
    const response = await server.read("native.lds.xQuery", {
      query: "for $e in doc_types return $e",
      startPos,
      maxCount: 1000,
      expectToReadAll: false,
    });
    const page = queryPage(response, startPos, 1000, ["object_name", "name"], false);
    if (page.incomplete)
      throw new HcmError(
        "QUERY_INCOMPLETE",
        "Каталог doc_types вернул неполный ответ: заголовки пользовательских типов не прочитаны.",
      );
    for (const row of page.items) {
      if (
        typeof row.object_name === "string" &&
        row.object_name &&
        typeof row.name === "string" &&
        row.name
      )
        titles.set(row.object_name, row.name);
    }
    if (page.nextStartPosition === undefined || page.nextStartPosition <= startPos) return titles;
    startPos = page.nextStartPosition;
  }
  throw new HcmError(
    "QUERY_INCOMPLETE",
    "Каталог doc_types превысил предел чтения страниц: заголовки пользовательских типов прочитаны не полностью.",
  );
}

/** Единый runtime: сессии, сериализация, локальные права и артефакты для всех интерфейсов. */
export class HcmRuntime implements RuntimePort {
  readonly gateway: NativeGateway;
  readonly results: ResultStore;
  readonly logs: LogReader;
  private readonly replies: ReplyPacker;
  private readonly server: HcmServer;
  private readonly schemaReader: SchemaReader;
  private readonly files: ServerFiles;
  private readonly objects: ServerObjects;
  private readonly rpcCatalog: RpcCatalog;
  private readonly context: OperationContext;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private closePromise: Promise<void> | undefined;
  constructor(
    readonly config: ConnectionConfig,
    /** Как дойти до сервера; по умолчанию — шлюз подключения. */
    port?: ServerPort,
  ) {
    this.results = new ResultStore(config);
    this.replies = new ReplyPacker(config, this.results);
    this.gateway = new NativeGateway(config);
    this.server = new HcmServer(port ?? trustedGatewayPort(this.gateway));
    this.logs = new LogReader({ call: (id, args) => this.server.read(id, args) }, config);
    this.files = new ServerFiles(this.server, config);
    this.rpcCatalog = new RpcCatalog(
      (fresh) => this.server.applicationInfo(fresh),
      (url) => this.server.call("native.lds.loadUrl", { url }),
    );
    this.schemaReader = new SchemaReader(
      () => this.server.applicationInfo(),
      async (url) =>
        requiredString(
          await this.server.call(
            url.startsWith("x-local://udt/") ? "web.pages.getForm" : "native.spxml2.getForm",
            { url },
          ),
          "ответ с формой",
        ),
      async (url) => (await this.objects.load({ url })).document.snapshot().data,
      undefined,
      undefined,
      () => readDocTypeTitles(this.server),
    );
    this.objects = new ServerObjects(this.server, this.schemaReader, {
      directory: this.results.directory,
      maxBytes: config.journalMaxBytes ?? LOCAL_LIMITS.journalMaxBytes,
    });
    this.context = {
      config,
      server: this.server,
      objects: this.objects,
      files: this.files,
      schema: this.schemaReader,
      logs: this.logs,
      results: this.results,
      rpcCatalog: this.rpcCatalog,
      pageBytes: this.replies.pageBytes,
      operationCount: operations.length,
      pipeline: {
        describe: (id) => this.describe(id),
        failure: (id, error) => this.failure(id, performance.now(), error, this.unsent(id)),
        step: (id, args, call) => this.perform(id, args, performance.now(), false, call),
        // async: и отказ до первого запроса приходит отклонённым промисом, а не исключением.
        invoke: async (id, args, signal) =>
          withRequestSignal(signal, () =>
            this.operation(id).run(this.context, args, {
              outcome: new WriteOutcome(),
              effect: "read",
            }),
          ),
      },
    };
  }
  listOperations(filter: OperationFilter = {}): OperationPage {
    return listHcmOperations(filter);
  }
  describe(id: string): OperationDefinition {
    return describeHcmOperation(id);
  }
  /**
   * Условные побочные эффекты по фактическим аргументам; MCP, CLI и SDK обязаны вызвать это
   * до маршрутизации.
   */
  getOperationEffect(id: string, args: Record<string, unknown> = {}): OperationEffect {
    return operationEffect(id, args);
  }
  /** Определение операции; отказ для неверного или неизвестного ID формулирует describe. */
  private operation(id: string): Operation {
    this.describe(id);
    return operationSpec(id)!;
  }
  call(id: string, args: Record<string, unknown> = {}): Promise<OperationResult> {
    const start = performance.now();
    const unsent = this.unsent(id);
    if (this.closed)
      return Promise.resolve(
        this.failure(id, start, new HcmError("RUNTIME_CLOSED", "Подключение уже закрыто."), unsent),
      );
    let snapshot: Record<string, unknown>;
    try {
      snapshot = inputObject(structuredClone(args));
    } catch {
      return Promise.resolve(
        this.failure(
          id,
          start,
          new HcmError(
            "INVALID_ARGUMENT",
            "Аргументы операции — не объект, или в них есть значение, которое нельзя скопировать.",
            "Нужно передать значения, совместимые с JSON; двоичные данные — как {base64: …}, XML — как {xml: …}.",
          ),
          unsent,
        ),
      );
    }
    // durationMs измеряет фактическое выполнение вызова, а не время ожидания в очереди.
    const run = this.queue.then(() => this.perform(id, snapshot, performance.now()));
    this.queue = run.catch(() => undefined);
    return run;
  }
  /** Вызов, отклонённый до первого запроса: исход not_sent несут только запись и выполнение кода. */
  private unsent(id: string): OperationCall {
    return { outcome: new WriteOutcome(), effect: operationDefinition(id)?.effect ?? "unknown" };
  }
  private authorize(effect: OperationEffect): void {
    if ((effect === "write" || effect === "unknown") && !this.config.permissions.write)
      throw new HcmError(
        "WRITE_DISABLED",
        "Подключение не разрешает запись.",
        permissionHint(this.config, "write"),
      );
    if ((effect === "execute" || effect === "unknown") && !this.config.permissions.execute)
      throw new HcmError(
        "EXECUTE_DISABLED",
        "Подключение не разрешает выполнять код, функции и запросы XQuery на сервере.",
        permissionHint(this.config, "execute"),
      );
  }
  private invalidateAfterWrite(
    id: string,
    args: Record<string, unknown>,
    state: OperationCall,
    error?: unknown,
  ): void {
    const verdict = state.outcome.verdict(state.effect, error);
    if (
      !verdict.sent ||
      verdict.mutationOutcome === "not_sent" ||
      id === "files.list" ||
      id === "runtime.batch" ||
      (id === "native.lds.xQuery" &&
        typeof args.query === "string" &&
        !/^\s*sql\s*:/i.test(args.query))
    )
      return;
    // Обычная запись документа объекта не меняет формы и библиотеки, но может затронуть общие документы.
    if (
      (id === "objects.create" || id === "objects.patch" || id === "objects.delete") &&
      (typeof args.url !== "string" || parsePhysicalDocumentId(args.url) !== undefined)
    ) {
      this.schemaReader.invalidateDocuments();
      return;
    }
    this.server.invalidateApplicationInfo();
    this.schemaReader.invalidate();
    this.rpcCatalog.invalidate();
  }
  private async perform(
    id: string,
    args: Record<string, unknown>,
    start: number,
    boundOutput = true,
    state: OperationCall = { outcome: new WriteOutcome(), effect: "read" },
  ): Promise<OperationResult> {
    let caughtError: unknown;
    try {
      const operation = this.operation(id);
      state.effect = operation.effect;
      validate(args, operation.inputSchema);
      state.effect = operationEffect(id, args);
      this.authorize(state.effect);
      const value = await operation.run(this.context, args, state);
      return await this.replies.success(id, start, value, boundOutput);
    } catch (error) {
      caughtError = error;
      return this.failure(id, start, error, state);
    } finally {
      this.invalidateAfterWrite(id, args, state, caughtError);
    }
  }
  private failure(
    id: string,
    start: number,
    error: unknown,
    state: OperationCall = { outcome: new WriteOutcome(), effect: "read" },
  ): OperationResult {
    const verdict = state.outcome.verdict(state.effect, error);
    // Сервер пишет отклонённый запрос или упавший на сервере код в свой лог.
    // Локальный отказ до отправки (нет executionId) на сервер не ходил.
    if (
      (error instanceof WsHcmApiError && error.status === 500) ||
      (error instanceof HcmError &&
        ((error.code === "SCRIPT_FAILED" && verdict.ids.executionId !== undefined) ||
          error.code === "UPLOAD_REFUSED"))
    )
      this.logs.serverWroteLog();
    const result = this.replies.failure(id, start, error, verdict, state);
    if (id === "objects.delete" && isMissingLoadError(error)) markMissingObjectMeta(result.meta);
    return result;
  }
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    return (this.closePromise = this.queue.then(() => this.gateway.close()).then(() => undefined));
  }
}
