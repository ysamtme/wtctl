import { WsHcmApiError } from "./error.js";
import { HttpTransport } from "./transport.js";
import type { RequestOptions, WebSocketFactory, WebSocketHeartbeatData, WebSocketHeartbeatInput } from "./types.js";
declare const ERROR_MESSAGES: {
    readonly WS_UNAVAILABLE: "Соединение WebSocket недоступно: нет webSocketFactory или собственной сессии web.";
    readonly WS_INVALID_INPUT: "Неверные аргументы проверки WebSocket.";
    readonly WS_HANDSHAKE_FAILED: "Сервер не установил соединение WebSocket.";
    readonly WS_AUTHENTICATION_REQUIRED: "Сервер требует входа для соединения WebSocket.";
    readonly WS_PERMISSION_DENIED: "Сервер запретил соединение WebSocket.";
    readonly WS_HEARTBEAT_FAILED: "Ответ на проверку WebSocket не получен, или сервер закрыл соединение с ошибкой.";
    readonly WS_RESPONSE_LIMIT: "Ответ по WebSocket превысил пределы размера или числа сообщений.";
    readonly WS_TRANSPORT_ERROR: "Соединение WebSocket оборвалось.";
    readonly WS_SESSION_CHANGED: "При соединении WebSocket сервер сменил cookie сессии.";
    readonly WS_DISPOSAL_FAILED: "Не удалось убедиться, что соединение WebSocket закрыто с этой стороны.";
};
export type WebSocketHeartbeatErrorCode = keyof typeof ERROR_MESSAGES;
type Phase = "preflight" | "connecting" | "heartbeat" | "closing";
/** Использует лишь публичный конструктор закреплённой библиотеки, её публичные события и методы. */
export declare const defaultWebSocketFactory: WebSocketFactory;
/** Ошибка проверки WebSocket с фиксированным кодом и компактной диагностикой. */
export declare class WebSocketHeartbeatError extends WsHcmApiError {
    readonly errorCode: WebSocketHeartbeatErrorCode;
    readonly hint: string;
    constructor(errorCode: WebSocketHeartbeatErrorCode, options?: {
        phase?: Phase;
        handshakeValidated?: boolean;
        heartbeatObserved?: boolean;
        status?: number;
        closeCode?: number;
        requestSent?: false;
    });
}
/** Отказать до начальной загрузки HTTP, если у подставного коннектора HTTP нет парного сокета. */
export declare function assertWebSocketAvailable(factory: WebSocketFactory | undefined): asserts factory is WebSocketFactory;
/**
 * Один ограниченный штатный heartbeat: без payload приложения, тегов LDS, переподключений
 * и гарантий доставки.
 */
export declare function webSocketHeartbeat(http: HttpTransport, factory: WebSocketFactory | undefined, input?: WebSocketHeartbeatInput, options?: RequestOptions): Promise<WebSocketHeartbeatData>;
export {};
