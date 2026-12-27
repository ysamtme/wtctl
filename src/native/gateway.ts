import type { NativeConfig, NativeOperation } from "../contracts.js";
import { WsHcmClient, type NativeSession, type WebSession } from "../protocol/client.js";
import { WsHcmBinaryResponse, type RequestOptions } from "../protocol/types.js";
import { WebSocketHeartbeatError } from "../protocol/websocket.js";
import { ArgumentError, WsHcmApiError, isTransportFailure } from "../protocol/error.js";
import { NATIVE_ENTRIES, type NativeEntry } from "./generated.js";
import { prepare } from "./validation.js";
import { freezeRegistry } from "../immutable.js";
import { getEffectiveNativeEffect, isInternalNative } from "./metadata.js";

const empty = { type: "object", properties: {}, required: [], additionalProperties: false };
// Замыкания явные и намеренно не дают доступа к произвольным полям и методам экземпляра.
const managed: NativeEntry[] = [];
managed.push({
  operation: {
    id: "anonymous.diagnostics.portal",
    profile: "anonymous",
    group: "diagnostics",
    method: "portal",
    title: "Portal status",
    description: "Прочитать статус стартовой страницы портала без перенаправлений и тела.",
    effect: "read",
    inputSchema: empty,
  },
  invoke: async (gateway, _args, options) => gateway.client.diagnostics.portal(options),
});
managed.push({
  operation: {
    id: "web.websocket.heartbeat",
    profile: "web",
    group: "websocket",
    method: "heartbeat",
    title: "Stock WebSocket heartbeat",
    description:
      "Отправить один $hbt на /services/main_ws_service с ограничением по времени и дождаться $ok. Ответ различает закрытие со стороны сервера и отсутствие подтверждения; прикладные сообщения и браузерный /api/spxml2/ws не охвачены.",
    effect: "read",
    inputSchema: {
      type: "object",
      properties: { timeoutMs: { type: "integer", minimum: 250, maximum: 10000 } },
      required: [],
      additionalProperties: false,
    },
  },
  invoke: async (gateway, args, options) => {
    gateway.client.assertWebSocketAvailable();
    return (await gateway.web(options)).heartbeat(args, options);
  },
});
const sessionDescriptions = {
  open: "Открыть сессию, которой владеет клиент; уже открытая используется повторно. Cookie и ID сессии LDS остаются внутри этого процесса.",
  close:
    "Закрыть сессию на сервере и убрать её из клиента; следующий вызов этого профиля откроет новую.",
};
for (const profile of ["native", "web"] as const) {
  for (const method of ["open", "close"] as const) {
    managed.push({
      operation: {
        id: `${profile}.session.${method}`,
        profile,
        group: "session",
        method,
        title: `${profile} session ${method}`,
        description: sessionDescriptions[method],
        effect: "read",
        inputSchema: empty,
      },
      invoke:
        method === "open"
          ? async (gateway, _args, options) => {
              if (profile === "native") await gateway.native(options);
              else await gateway.web(options);
              return { opened: true, profile };
            }
          : async (gateway) => {
              await gateway.closeProfile(profile);
              return { closed: true, profile };
            },
    });
  }
}
/** Чтение, чей двоичный ответ шлюз отдаёт потоком без предела maxResponseBytes: тело читает вызывающий. */
const streams: Readonly<Record<string, NativeEntry["invoke"]>> = {
  "native.lds.loadUrl": async (gateway, args, options) =>
    (await gateway.native(options)).lds.loadUrl(
      { url: args.url as string, useBinaryResponse: true },
      { ...options, maxResponseBytes: Infinity },
    ),
};

const entries = freezeRegistry([...NATIVE_ENTRIES, ...managed]);
const byId = new Map(entries.map((entry) => [entry.operation.id, entry]));
if (byId.size !== entries.length) throw new Error("ID низкоуровневой операции повторяется");
export function getNativeOperations(): readonly NativeOperation[] {
  return entries.map((entry) => entry.operation).filter((item) => !isInternalNative(item.id));
}

/**
 * Эффект операции реестра для этих аргументов (и внутренней); undefined для неизвестного ID.
 * @internal
 */
export function nativeEffect(
  id: string,
  args: Record<string, unknown>,
): NativeOperation["effect"] | undefined {
  const entry = byId.get(id);
  return entry && getEffectiveNativeEffect(entry.operation, args);
}

/** Любой сбой внутри ошибки очистки — HTTP 401 сервера: он больше не знает сессию. */
function sessionGone(error: unknown): boolean {
  if (!(error instanceof WsHcmApiError) || error.kind !== "cleanup") return false;
  const causes = error.cause instanceof AggregateError ? error.cause.errors : [error.cause];
  return causes.every((cause) => cause instanceof WsHcmApiError && cause.status === 401);
}

const failedLogins = new WeakSet<object>();
/**
 * Сбой случился при открытии сессии: сама операция не отправлена.
 * @internal
 */
export function loginFailed(error: unknown): boolean {
  return typeof error === "object" && error !== null && failedLogins.has(error);
}

function abortedError(): WsHcmApiError {
  return new WsHcmApiError("http", "HTTP-запрос прерван", {
    requestSent: false,
    details: { network: "aborted" },
  });
}

const trustedPorts = new WeakMap<
  NativeGateway,
  {
    call(id: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
    stream<T>(
      id: string,
      args: Record<string, unknown>,
      read: (body: AsyncIterable<Uint8Array>) => Promise<T>,
      signal?: AbortSignal,
    ): Promise<T>;
  }
>();

/**
 * Доверенный порт для HcmRuntime: аргументы уже скопированы на входе runtime или созданы заново
 * внутри операции, поэтому повторный structuredClone не нужен; подмена call/stream на экземпляре
 * или прототипе и обёртки Proxy сохраняются.
 * @internal
 */
export function trustedGatewayPort(gateway: NativeGateway) {
  const internal = trustedPorts.get(gateway);
  return {
    call(id: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
      return internal && gateway.call === ORIGINAL_CALL
        ? internal.call(id, args, signal)
        : gateway.call(id, args, signal);
    },
    stream<T>(
      id: string,
      args: Record<string, unknown>,
      read: (body: AsyncIterable<Uint8Array>) => Promise<T>,
      signal?: AbortSignal,
    ): Promise<T> {
      return internal && gateway.stream === ORIGINAL_STREAM
        ? internal.stream(id, args, read, signal)
        : gateway.stream(id, args, read, signal);
    },
  };
}

/** Владелец состояния для SDK, MCP и CLI. Вызовы идут по очереди: сессия не путается. */
export class NativeGateway {
  readonly client: WsHcmClient;
  private nativeSession: Promise<NativeSession> | undefined;
  private webSession: Promise<WebSession> | undefined;
  private closed = false;
  private accepting = true;
  private queue: Promise<unknown> = Promise.resolve();
  private closePromise: Promise<void> | undefined;

  constructor(config: NativeConfig) {
    if ((config.username === undefined) !== (config.password === undefined))
      throw new ArgumentError("Имя пользователя и пароль задают вместе.");
    this.client = new WsHcmClient({
      baseUrl: config.baseUrl,
      timeoutMs: config.timeoutMs,
      maxResponseBytes: config.maxResponseBytes,
      ...(config.fetch ? { fetch: config.fetch } : {}),
      ...(config.webSocketFactory === undefined
        ? {}
        : { webSocketFactory: config.webSocketFactory }),
      ...(config.username === undefined
        ? {}
        : { auth: { username: config.username, password: config.password! } }),
    });
    trustedPorts.set(this, {
      call: (id, args, signal) => this.callInternal(id, args, signal, false),
      stream: (id, args, read, signal) => this.streamInternal(id, args, read, signal, false),
    });
  }
  private assertOpen(): void {
    if (this.closed) throw new WsHcmApiError("protocol", "Шлюз закрыт");
  }
  native(options?: RequestOptions): Promise<NativeSession> {
    this.assertOpen();
    return (this.nativeSession ??= this.client.openNativeSession(options).catch((error) => {
      this.nativeSession = undefined;
      if (error instanceof Error) failedLogins.add(error);
      throw error;
    }));
  }
  web(options?: RequestOptions): Promise<WebSession> {
    this.assertOpen();
    return (this.webSession ??= this.client.openWebSession(options).catch((error) => {
      this.webSession = undefined;
      if (error instanceof Error) failedLogins.add(error);
      throw error;
    }));
  }
  private takeProfile(profile: "native" | "web") {
    const session = profile === "native" ? this.nativeSession : this.webSession;
    if (profile === "native") this.nativeSession = undefined;
    else this.webSession = undefined;
    return session;
  }
  async closeProfile(profile: "native" | "web"): Promise<void> {
    const session = this.takeProfile(profile);
    if (session) await (await session).close();
  }
  call(id: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    return this.callInternal(id, args, signal, true);
  }
  private callInternal(
    id: string,
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
    clone: boolean,
  ): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(abortedError());
    const options = signal === undefined ? undefined : { signal };
    return this.enqueue(
      id,
      args,
      async (entry, snapshot) => this.output(await this.invoke(entry, snapshot, options)),
      clone,
    );
  }
  /**
   * Двоичный ответ операции потоком, без предела maxResponseBytes: read читает тело, и очередь
   * ждёт, пока он не закончит. Недочитанное тело отменяется.
   */
  stream<T>(
    id: string,
    args: Record<string, unknown>,
    read: (body: AsyncIterable<Uint8Array>) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.streamInternal(id, args, read, signal, true);
  }
  private streamInternal<T>(
    id: string,
    args: Record<string, unknown>,
    read: (body: AsyncIterable<Uint8Array>) => Promise<T>,
    signal: AbortSignal | undefined,
    clone: boolean,
  ): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortedError());
    if (!Object.hasOwn(streams, id))
      return Promise.reject(new WsHcmApiError("protocol", "Операция не отдаёт ответ потоком"));
    const options = signal === undefined ? undefined : { signal };
    return this.enqueue(
      id,
      args,
      async (entry, snapshot) => {
        const response = await this.invoke({ ...entry, invoke: streams[id]! }, snapshot, options);
        if (!(response instanceof WsHcmBinaryResponse))
          throw new WsHcmApiError("protocol", "Ответ сервера — не поток байт");
        const body = response.body ?? new ReadableStream({ start: (stream) => stream.close() });
        try {
          // В Node поток ответа перебирается for await, хотя типы DOM этого не знают.
          return await read(body as unknown as AsyncIterable<Uint8Array>);
        } finally {
          await body.cancel().catch(() => undefined);
        }
      },
      clone,
    );
  }
  /** Вызовы идут по очереди; проверяется собственный снимок аргументов. */
  private enqueue<T>(
    id: string,
    args: Record<string, unknown>,
    run: (entry: NativeEntry, snapshot: Record<string, unknown>) => Promise<T>,
    clone: boolean,
  ): Promise<T> {
    if (!this.accepting) return Promise.reject(new WsHcmApiError("protocol", "Шлюз закрыт"));
    const entry = byId.get(id);
    if (!entry)
      return Promise.reject(new WsHcmApiError("protocol", "Неизвестная низкоуровневая операция"));
    let snapshot: Record<string, unknown>;
    // На публичном входе берётся свой снимок: вызывающий не может подменить URL или вложенные
    // обёртки XML и двоичных данных, пока предыдущий принятый вызов занимает очередь.
    try {
      snapshot = prepare(clone ? structuredClone(args) : args, entry.operation.inputSchema);
    } catch (error) {
      return Promise.reject(error);
    }
    const result = this.queue.then(() => run(entry, snapshot));
    this.queue = result.catch(() => undefined);
    return result;
  }
  /**
   * Сервер сбрасывает сессию, простоявшую без дела (на стендах — в пределах двадцати минут),
   * или закрытую с его стороны; каждый следующий запрос получает HTTP 401. Долгоживущий владелец
   * остался бы без доступа, поэтому сброшенная сессия заменяется новым входом, и запрос
   * отправляется ещё раз. Операция шлюза — один запрос, и сервер отклоняет его до обработки,
   * поэтому повтор не может выполнить что-либо дважды. Операции из нескольких запросов
   * собираются выше, в runtime: так повторяется только отклонённый запрос.
   */
  private async invoke(
    entry: NativeEntry,
    args: Record<string, unknown>,
    options?: RequestOptions,
  ): Promise<unknown> {
    if (options?.signal?.aborted) throw abortedError();
    const profile = entry.operation.profile;
    const session =
      profile === "native" ? this.nativeSession : profile === "web" ? this.webSession : undefined;
    try {
      return await entry.invoke(this, args, options);
    } catch (error) {
      // Без предыдущей сессии это был сам вход: его отказ окончателен.
      const authExpired =
        (error instanceof WsHcmApiError && error.kind === "auth" && error.status === 401) ||
        (error instanceof WebSocketHeartbeatError &&
          error.errorCode === "WS_AUTHENTICATION_REQUIRED");
      if (
        session === undefined ||
        profile === "anonymous" ||
        !authExpired ||
        entry.operation.group === "session"
      )
        throw error;
      const current = profile === "native" ? this.nativeSession : this.webSession;
      if (current === session) {
        this.takeProfile(profile);
        (await session).disposeLocal();
      }
      if (options?.signal?.aborted) throw abortedError();
      return entry.invoke(this, args, options);
    }
  }
  private async output(result: unknown): Promise<unknown> {
    if (result === undefined) return { completed: true };
    if (result instanceof WsHcmBinaryResponse) {
      const bytes = new Uint8Array(await new Response(result.body).arrayBuffer());
      return {
        kind: "binary",
        bytes,
        contentType: result.headers.get("content-type") ?? "application/octet-stream",
      };
    }
    if (result && typeof result === "object" && "data" in result && "rawBody" in result)
      return (result as { data: unknown }).data;
    return result;
  }
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.accepting = false;
    return (this.closePromise = this.finishClose());
  }
  private async finishClose(): Promise<void> {
    await this.queue;
    this.closed = true;
    const errors: unknown[] = [];
    let transportLost = false;
    // Закрытие одного профиля должно завершиться полностью, прежде чем другой сможет отправлять.
    // Так потеря транспорта останавливает дальнейшую очистку без гонок выхода с запросами в полёте.
    for (const profile of ["native", "web"] as const) {
      try {
        if (transportLost) {
          const session = this.takeProfile(profile);
          if (session) (await session).disposeLocal();
        } else await this.closeProfile(profile);
      } catch (error) {
        // Сессию, которую сервер уже сбросил, закрывать не нужно.
        if (sessionGone(error)) continue;
        errors.push(error);
        transportLost ||= isTransportFailure(error);
      }
    }
    this.client.close();
    if (errors.length)
      throw new WsHcmApiError("cleanup", "Не удалось закрыть сессии шлюза", {
        details: { errorCount: errors.length, remoteCleanupStopped: transportLost },
        cause:
          errors.length === 1
            ? errors[0]
            : new AggregateError(errors, "Ошибки при закрытии сессий шлюза"),
      });
  }
}

const ORIGINAL_CALL = NativeGateway.prototype.call;
const ORIGINAL_STREAM = NativeGateway.prototype.stream;
