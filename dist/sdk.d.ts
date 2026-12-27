import type { ResultExportData, ResultExportInput } from "./results.js";
import type { CheckData } from "./self-check.js";
import { HcmError } from "./errors.js";
import { type AgentCancelData, type AgentRunData, type AgentStatusData, type ScriptData, type ScriptJsonData } from "./scripts.js";
import { type BatchDeletedObjectsData, type CreatedObjectData, type CreatePreviewData, type PatchPreviewData, type PatchedObjectData, type DeletedObjectData } from "./objects.js";
import type { ServerInfoInput, ServerInfoData } from "./server-info.js";
import type { FileExistsInput, FileExistsData, FileReadInput, FileReadData } from "./files.js";
import type { FileWriteInput, FileWriteData, FileDeleteInput, FileDeleteData } from "./files.js";
import type { FileListInput, FileListData, FileSaveInput, FileSaveData } from "./files.js";
import type { SchemaInput, SchemaResult, SchemaTypesInput, SchemaTypesResult } from "./schema.js";
import type { ConnectionConfig, OperationDefinition, OperationError, OperationFilter, OperationPage, OperationResult } from "./contracts.js";
import type { LogListInput, LogReadInput, LogSearchInput, LogFollowInput } from "./logs.js";
import type { LogEntry, LogFiles, LogMatches, LogNews, LogText } from "./log-output.js";
import type { RpcCatalogFilter, RpcCatalogPage, RpcDescribeOptions, RpcTargetDescription } from "./rpc-catalog.js";
import type { WebSocketHeartbeatInput, WebSocketHeartbeatData } from "./protocol/index.js";
import type { AgentStatusInput, BatchData, BatchInput, CancelAgentInput, ClearedUploadChunksData, ClearUploadChunksInput, CreateInput, DeleteManyInput, DeleteOptions, GetManyData, GetManyInput, GetOptions, HcmCallOptions, HcmData, HcmResult, HcmScopeOptions, LogSearchEventsInput, MissingDeletedObjectData, ObjectData, ObjectTarget, PatchOptions, QueryData, QueryInput, ResultPage, ResultReadInput, RpcAsyncData, RpcInput, RpcValueData, RunAgentInput, StatusData, UploadChunkInput, UploadedChunkData, UploadedFileData, UploadFileInput } from "./sdk-types.js";
export type { AgentStatusInput, BatchData, BatchInput, BatchStep, CancelAgentInput, ClearedUploadChunksData, ClearUploadChunksInput, CreateInput, DeleteManyInput, DeleteOptions, FilterCondition, FilterValue, GetManyData, GetManyInput, GetOptions, HcmCallOptions, HcmData, HcmResult, HcmScopeOptions, LogSearchEventsInput, MissingDeletedObjectData, ObjectData, ObjectTarget, PatchOperation, PatchOptions, QueryData, QueryInput, QueryOptions, ResultMeta, ResultPage, ResultReadInput, RpcArgument, RpcAsyncData, RpcInput, RpcTypedArgument, RpcValueData, RpcXmlArgument, RunAgentInput, StatusData, StoredResultData, UploadChunkInput, UploadedChunkData, UploadedFileData, UploadFileInput, } from "./sdk-types.js";
/**
 * Ошибка, которую бросает unwrap при ok:false: code, message, hint, details и mutationOutcome
 * взяты из error ответа.
 */
export declare class HcmOperationError extends HcmError {
    /** Ответ целиком, с частичными данными. В JSON ошибки не попадает. */
    readonly result: OperationResult;
    /** Ошибка закрытия подключения, если и оно не удалось; её же возвращает getCleanupError. */
    readonly cleanupError?: HcmError;
    private readonly operationError;
    constructor(result: OperationResult, operationError?: OperationError | undefined);
    /** error ответа, как его вернула операция. */
    toJSON(): OperationError;
}
/**
 * Ответ больше outputLimitBytes и сохранён локально; unwrap бросает эту ошибку, чтобы начало данных
 * нельзя было принять за все данные. Код RESULT_STORED.
 */
export declare class HcmStoredResultError extends HcmOperationError {
    /** ID сохранённого результата: его читают readAllResult, readResult и exportResult. */
    readonly resultId: string;
    constructor(result: OperationResult, resultId: string);
}
/**
 * Операция в withHcmClient или use выполнена, но подключение не закрылось. Код CLEANUP_FAILED.
 * Результат операции — в value; повторять её не нужно.
 */
export declare class HcmCleanupError<T = unknown> extends HcmError {
    /** Что вернула функция, переданная в withHcmClient или use. */
    readonly value: T;
    constructor(value: T);
}
/**
 * Переводит 64-битный ID объекта из 0x… или десятичной строки в каноническую десятичную запись.
 * Некорректный ввод отклоняется с HcmError INVALID_ARGUMENT.
 */
export declare function toDecimalId(id: string): string;
/**
 * Переводит 64-битный ID объекта из десятичной строки или 0x… в каноническую запись 0x… из 16
 * заглавных шестнадцатеричных цифр. Некорректный ввод отклоняется с HcmError INVALID_ARGUMENT.
 */
export declare function toHexId(id: string): string;
/**
 * Описание операции по ID, без подключения к серверу: то же, что client.describe. Неизвестный
 * ID — HcmError UNKNOWN_OPERATION.
 */
export declare function describeHcmOperation(id: string): OperationDefinition;
/**
 * data ответа. Бросает HcmOperationError при ok:false и HcmStoredResultError, если ответ сохранён
 * локально (meta.truncated).
 */
export declare function unwrap<T>(result: HcmResult<T>): T;
/** data ответа любой операции; бросает так же, как для HcmResult. */
export declare function unwrap<T = unknown>(result: OperationResult): T;
/**
 * Клиент сервера по одному подключению. Каждый метод — операция клиента: ответ, права и исходы
 * записи те же, что у call, CLI и MCP-сервера. Методы не бросают при отказе сервера: ответ
 * приходит с ok:false, data достаёт unwrap. Подключение закрывает close или сам withHcmClient.
 */
export declare class HcmClient {
    /** Клиент по подключению из loadConfig; сессия на сервере открывается при первом вызове. */
    constructor(config: ConnectionConfig);
    /** Операции клиента, по странице: поиск по словам, теме, группе, эффекту. Сервер не вызывается. */
    listOperations(filter?: OperationFilter): OperationPage;
    /** Описание операции по ID со схемой аргументов; неизвестный ID — HcmError UNKNOWN_OPERATION. */
    describe(id: string): OperationDefinition;
    /**
     * Любая операция по ID: call("native.lds.loadDoc", {url}). Аргументы — как в describe(id).
     * Тип data задаёт параметр T; клиент его не проверяет.
     */
    call<T = unknown>(id: string, args?: HcmData, options?: HcmCallOptions): Promise<HcmResult<T>>;
    /** Несколько объектов за один вызов, до 100; у непрочитанного объекта в его элементе стоит error. */
    getMany<T extends object = HcmData>(input: GetManyInput, options?: HcmCallOptions): Promise<HcmResult<GetManyData<T>>>;
    /** Связь с сервером: версия сервера, база данных (database), userId и права подключения. Ничего не меняет. */
    status(options?: HcmCallOptions): Promise<HcmResult<StatusData>>;
    /**
     * Проверка подключения по шагам: вход, версия, запрос, документ, схема, библиотеки, логи, портал;
     * при праве execute — ещё код на сервере. Запись не проверяется.
     */
    check(options?: HcmCallOptions): Promise<HcmResult<CheckData>>;
    /** Сведения о сервере, которые он отдаёт админке при запуске: версия, ОС, база, папки. */
    serverInfo(input?: ServerInfoInput, options?: HcmCallOptions): Promise<HcmResult<ServerInfoData>>;
    /** Есть ли файл или папка по адресу x-local://…; о содержимом и правах ответ ничего не говорит. */
    fileExists(input: FileExistsInput, options?: HcmCallOptions): Promise<HcmResult<FileExistsData>>;
    /** Сохраняет файл сервера на этот компьютер байт в байт, любого размера. */
    readFile(input: FileSaveInput, options?: HcmCallOptions): Promise<HcmResult<FileSaveData>>;
    /** Файл по адресу сервера: text, если это текст в UTF-8, иначе base64. */
    readFile(input: FileReadInput, options?: HcmCallOptions): Promise<HcmResult<FileReadData>>;
    /** Аргумент, собранный заранее как FileReadInput или FileSaveInput: ответ — FileReadData или FileSaveData. */
    readFile(input: FileReadInput | FileSaveInput, options?: HcmCallOptions): Promise<HcmResult<FileReadData | FileSaveData>>;
    /** Один уровень папки сервера: файлы с размером и вложенные папки. Нужно право execute. */
    listFiles(input: FileListInput, options?: HcmCallOptions): Promise<HcmResult<FileListData>>;
    /**
     * Записывает файл по адресу x-local://… целиком из text, base64 или файла на диске (file) и сверяет
     * записанное; папки сервер создаёт сам. Нужно право write, в папку кода (wt, wtv, custom…) — ещё
     * execute.
     */
    writeFile(input: FileWriteInput, options?: HcmCallOptions): Promise<HcmResult<FileWriteData>>;
    /** Удаляет файл по адресу x-local://…. Нужно право write, в папке кода — ещё execute. */
    deleteFile(input: FileDeleteInput, options?: HcmCallOptions): Promise<HcmResult<FileDeleteData>>;
    /**
     * Одна страница поиска: в каталоге по условиям или запросом XQuery (ему нужно право execute).
     * Дальше — startPosition: nextStartPosition; все страницы сразу перебирает queryRows.
     */
    query<T = HcmData>(input: QueryInput, options?: HcmCallOptions): Promise<HcmResult<QueryData<T>>>;
    /**
     * Строки каталога или запроса XQuery со всех страниц по порядку; страницы листает сам.
     * Аргументы те же, что у query. Страницу, которая не поместилась в outputLimitBytes и
     * сохранилась локально, дочитывает через readAllResult. Неполная страница (incomplete) —
     * ошибка QUERY_INCOMPLETE после её строк.
     */
    queryRows<T = HcmData>(input: QueryInput, options?: HcmCallOptions): AsyncGenerator<T, void, undefined>;
    /** Документ объекта по id или url; fields — только эти поля верхнего уровня. */
    get<T extends object = HcmData>(input: ObjectTarget & GetOptions, options?: HcmCallOptions): Promise<HcmResult<ObjectData<T>>>;
    /** Предпросмотр создания: проверяет тип, поля, форму и базу без записи; право write не требуется. */
    create(input: CreateInput<object> & {
        /** Проверить без создания. */
        readonly preview: true;
    }, options?: HcmCallOptions): Promise<HcmResult<CreatePreviewData>>;
    /**
     * Создаёт объект; ID выдаёт сервер, после записи объект перечитывается и сверяется. Нужно право
     * write. Обработчики, которые админка выполняет при создании, не запускаются.
     */
    create(input: CreateInput<object> & {
        /** Создать объект (по умолчанию false). */
        readonly preview?: false;
    }, options?: HcmCallOptions): Promise<HcmResult<CreatedObjectData>>;
    /** Создаёт объект или проверяет поля при preview:true (возвращает CreatePreviewData). */
    create(input: CreateInput<object>, options?: HcmCallOptions): Promise<HcmResult<CreatedObjectData | CreatePreviewData>>;
    /** Предпросмотр правки полей объекта без записи на сервер; право write не требуется. */
    patch(input: ObjectTarget & PatchOptions & {
        /** Показать изменения без записи. */
        readonly preview: true;
    }, options?: HcmCallOptions): Promise<HcmResult<PatchPreviewData>>;
    /**
     * Меняет поля объекта, остальное содержимое документа сохраняется. Нужно право write.
     * С preview:true или правкой без изменений ничего не записывает: ответ — PatchPreviewData.
     */
    patch(input: ObjectTarget & PatchOptions, options?: HcmCallOptions): Promise<HcmResult<PatchedObjectData | PatchPreviewData>>;
    /** Пакетно удаляет до 100 объектов по ID безвозвратно (permanent:true, право write). */
    delete(input: DeleteManyInput, options?: HcmCallOptions): Promise<HcmResult<BatchDeletedObjectsData>>;
    /** Удаляет объект безвозвратно; с ignoreMissing:true отсутствие объекта до удаления возвращает MissingDeletedObjectData. */
    delete(input: ObjectTarget & DeleteOptions & {
        /** Не считать ошибкой отсутствие объекта до удаления. */
        readonly ignoreMissing: true;
    }, options?: HcmCallOptions): Promise<HcmResult<DeletedObjectData | MissingDeletedObjectData>>;
    /** Удаляет документ объекта безвозвратно; нужны permanent:true и право write. */
    delete(input: ObjectTarget & DeleteOptions & {
        /** Отказывать при отсутствии объекта (по умолчанию false). */
        readonly ignoreMissing?: false;
    }, options?: HcmCallOptions): Promise<HcmResult<DeletedObjectData>>;
    /** Удаляет один или несколько объектов безвозвратно; нужны permanent:true и право write. */
    delete(input: (ObjectTarget & DeleteOptions) | DeleteManyInput, options?: HcmCallOptions): Promise<HcmResult<DeletedObjectData | MissingDeletedObjectData | BatchDeletedObjectsData>>;
    /** Поля типа объекта по странице: свои, унаследованные, настраиваемые и поля каталога. */
    schema(input: SchemaInput, options?: HcmCallOptions): Promise<HcmResult<SchemaResult>>;
    /** Типы объектов сервера: тип, каталог, заголовок, число настраиваемых полей. */
    types(input?: SchemaTypesInput, options?: HcmCallOptions): Promise<HcmResult<SchemaTypesResult>>;
    /** Запускает функцию библиотеки сервера фоновой задачей; в ответе TrackingID. Нужно право execute. */
    rpc(input: RpcInput & {
        /** Запустить фоновой задачей. */
        readonly async: true;
    }, options?: HcmCallOptions): Promise<HcmResult<RpcAsyncData>>;
    /** Вызывает функцию библиотеки сервера синхронно; типизированное значение приходит в data.value (нетипизированный XML — сырым ответом сервера). Нужно право execute; функция может менять данные. */
    rpc<T = unknown>(input: RpcInput & {
        /** Выполнить синхронно (по умолчанию false). */
        readonly async?: false;
    }, options?: HcmCallOptions): Promise<HcmResult<RpcValueData<T>>>;
    /** Вызывает функцию библиотеки сервера синхронно или фоновой задачей по полю async. Нужно право execute. */
    rpc<T = unknown>(input: RpcInput, options?: HcmCallOptions): Promise<HcmResult<RpcValueData<T> | RpcAsyncData>>;
    /** Функции библиотек сервера по странице: имя и параметры. Сами функции не вызываются. */
    listRpc(input?: RpcCatalogFilter, options?: HcmCallOptions): Promise<HcmResult<RpcCatalogPage>>;
    /** Параметры функции «библиотека.функция», с source:true — и её код. Функция не вызывается. */
    describeRpc(targetId: string, options?: RpcDescribeOptions, callOptions?: HcmCallOptions): Promise<HcmResult<RpcTargetDescription>>;
    /**
     * Выполняет код SP-XML Script на сервере; нужно право execute, отката нет. Код присваивает
     * массив переменной RESULT, params доступен в коде как PARAMS.
     */
    execute<T = unknown>(code: string, params?: object, options?: HcmCallOptions): Promise<HcmResult<ScriptData<T>>>;
    /**
     * Выполняет код SP-XML Script на сервере с аргументами одним объектом {code, params};
     * нужно право execute, отката нет.
     */
    execute<T = unknown>(input: {
        /** Код SP-XML Script. */
        code: string;
        /** Параметры: в коде переменная PARAMS. */
        params?: object;
    }, options?: HcmCallOptions): Promise<HcmResult<ScriptData<T>>>;
    /** Выполняет код SP-XML Script на сервере: принимает строку или объект {code, params}. */
    execute<T = unknown>(code: string | {
        /** Код SP-XML Script. */
        code: string;
        /** Параметры: в коде переменная PARAMS. */
        params?: object;
    }, paramsOrOptions?: object, options?: HcmCallOptions): Promise<HcmResult<ScriptData<T>>>;
    /**
     * Выполняет код SP-XML Script на сервере, кодируя RESULT на сервере через EncodeJson(RESULT),
     * и разбирает JSON на клиенте с сохранением типов number, boolean и null (64-битные ID по-прежнему
     * передавать строкой, например `doc.DocID + ''`, т.к. JSON.parse округляет целые больше 2^53−1).
     * Проверяет ES6 до отправки и сохраняет точные номера строк кода пользователя в ошибках; если ответ
     * больше outputLimitBytes, дочитывает его целиком. Нужно право execute, отката нет.
     */
    executeJson<T = unknown>(code: string, params?: object, options?: HcmCallOptions): Promise<HcmResult<ScriptJsonData<T>>>;
    /**
     * Запускает агента сервера в отдельном потоке и по умолчанию ждёт завершения (до waitTimeoutMs,
     * по умолчанию 120000 мс); нужно право execute. С wait:false возвращает threadId сразу (для
     * агентов на C# threadId может отсутствовать). При истечении waitTimeoutMs возвращает
     * AGENT_WAIT_TIMEOUT (mutationOutcome: confirmed), при сбое опроса — AGENT_STATUS_FAILED
     * (confirmed). Ошибки кода агента сервера — только в логе xhttp.
     */
    runAgent(input: RunAgentInput, options?: HcmCallOptions): Promise<HcmResult<AgentRunData>>;
    /**
     * Список текущих и недавно завершённых запусков агентов сервера; фильтруется по id, threadId,
     * status и limit. С threadId и wait:true ждёт завершения запуска (при таймауте —
     * AGENT_WAIT_TIMEOUT). Право execute не требуется.
     */
    agentStatus(input?: AgentStatusInput, options?: HcmCallOptions): Promise<HcmResult<AgentStatusData>>;
    /**
     * Останавливает выполняющегося агента сервера по threadId (roleUID определяется автоматически,
     * если не задан; при отсутствии работающего потока — AGENT_NOT_RUNNING с not_sent). Нужно право
     * write; уже сделанные изменения не откатываются.
     */
    cancelAgent(input: CancelAgentInput, options?: HcmCallOptions): Promise<HcmResult<AgentCancelData>>;
    /**
     * Несколько операций одним вызовом; права проверяются для каждого шага. Не транзакция:
     * выполненные шаги не откатываются.
     */
    batch(input: BatchInput, options?: HcmCallOptions): Promise<HcmResult<BatchData>>;
    /** Страница сохранённого результата: список — по элементам, текст — по символам. */
    readResult<T = unknown>(input: ResultReadInput, options?: HcmCallOptions): Promise<HcmResult<ResultPage<T>>>;
    /**
     * Дочитывает сохранённый результат целиком без ручного цикла readResult: список, текст или
     * объект возвращаются в том же виде, в каком их отдала бы исходная операция без усечения.
     */
    readAllResult<T = unknown>(resultId: string, options?: HcmCallOptions): Promise<HcmResult<T>>;
    /** Записывает сохранённый результат целиком в файл на этом компьютере. */
    exportResult(input: ResultExportInput, options?: HcmCallOptions): Promise<HcmResult<ResultExportData>>;
    /** Загружает файл в папку загрузок сервера так же, как админка; нужно право write. */
    uploadFile(input: UploadFileInput, options?: HcmCallOptions): Promise<HcmResult<UploadedFileData>>;
    /**
     * Отправляет одну часть загрузки по частям; последняя часть собирает файл. Нужно право write.
     * Перед последней частью загруженное проверить чтением; после ошибки на последней части не повторять.
     */
    uploadChunk(input: UploadChunkInput, options?: HcmCallOptions): Promise<HcmResult<UploadedChunkData>>;
    /** Просит сервер удалить части загрузки fileId; нужно право write. Удаление ответ не подтверждает. */
    clearUploadChunks(input: ClearUploadChunksInput, options?: HcmCallOptions): Promise<HcmResult<ClearedUploadChunksData>>;
    /** Проверка WebSocket сервера: одно сообщение $hbt и ожидание $ok. */
    heartbeat(input?: WebSocketHeartbeatInput, options?: HcmCallOptions): Promise<HcmResult<WebSocketHeartbeatData>>;
    /** Логи сервера, сначала свежие. */
    listLogs(input?: LogListInput, options?: HcmCallOptions): Promise<HcmResult<LogFiles>>;
    /** Текст лога: конец файла или весь файл. */
    readLog(input: LogReadInput, options?: HcmCallOptions): Promise<HcmResult<LogText>>;
    /** События лога по тексту, уровню или потоку; многострочное событие приходит целиком. */
    searchLogs(input: LogSearchInput, options?: HcmCallOptions): Promise<HcmResult<LogMatches>>;
    /**
     * События лога со всех страниц поиска по порядку; страницы листает сам (аналог queryRows).
     * Принимает имя типа лога без .log, фиксирует файл и expectedFingerprint, повторяет LOG_READ_UNAVAILABLE.
     */
    searchLogEvents(input: LogSearchEventsInput, options?: HcmCallOptions): AsyncGenerator<LogEntry, void, undefined>;
    /** Новые события лога с прошлого вызова: cursor из прошлого ответа. */
    followLog(input: LogFollowInput, options?: HcmCallOptions): Promise<HcmResult<LogNews>>;
    /** Закрывает сессию на сервере. После close методы отвечают ошибкой RUNTIME_CLOSED. */
    close(): Promise<void>;
    /**
     * Вызывает action с этим клиентом и закрывает подключение ровно один раз — и после успеха,
     * и после ошибки. Как withHcmClient, но для уже созданного клиента.
     */
    use<T>(action: (client: HcmClient) => Promise<T>, options?: HcmScopeOptions<T>): Promise<T>;
}
/**
 * Ошибка закрытия подключения, если withHcmClient или use не смогли закрыть его после ошибки
 * операции; иначе undefined. Пойманная ошибка при этом — ошибка операции.
 */
export declare function getCleanupError(error: unknown): HcmError | undefined;
/**
 * Создаёт клиент по подключению, вызывает action и закрывает подключение — и после успеха, и после
 * ошибки. Возвращает то, что вернул action. Права — те, что заданы в подключении.
 */
export declare function withHcmClient<T>(config: ConnectionConfig, action: (client: HcmClient) => Promise<T>, options?: HcmScopeOptions<T>): Promise<T>;
