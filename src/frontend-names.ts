import { unknownOperationHint } from "./catalog.js";
import type { OperationResult } from "./contracts.js";
import { HcmError } from "./errors.js";

// Тексты ошибок пишутся один раз, в runtime, с ID операций. Вызывающий MCP-сервер знает
// инструменты, вызывающий команду — подкоманды, вызывающий SDK — методы клиента и функции пакета:
// каждый интерфейс показывает свои имена.
// Операции без отдельного инструмента MCP называются с нужным hcm_api_* и своим ID.
export const NAMES: Readonly<
  Record<string, readonly [tool: string, command: string, sdk: string]>
> = {
  "runtime.status": ["hcm_status", "wtctl status", "client.status"],
  "runtime.check": ["hcm_check", "wtctl check", "client.check"],
  "runtime.query": ["hcm_query", "wtctl query", "client.query"],
  "runtime.batch": ["hcm_api_read/write/execute (runtime.batch)", "wtctl run", "client.batch"],
  "server.info": ["hcm_api_read (server.info)", "wtctl server info", "client.serverInfo"],
  "schema.types": ["hcm_types", "wtctl types", "client.types"],
  "schema.get": ["hcm_schema", "wtctl schema", "client.schema"],
  "objects.get": ["hcm_object_get", "wtctl object get", "client.get"],
  "objects.create": ["hcm_object_create", "wtctl object create", "client.create"],
  "objects.patch": ["hcm_object_patch", "wtctl object patch", "client.patch"],
  "objects.delete": ["hcm_object_delete", "wtctl object delete", "client.delete"],
  "files.read": ["hcm_api_read/write (files.read)", "wtctl files read", "client.readFile"],
  "files.exists": ["hcm_api_read (files.exists)", "wtctl files exists", "client.fileExists"],
  "files.list": ["hcm_api_execute (files.list)", "wtctl files list", "client.listFiles"],
  "files.write": ["hcm_api_write (files.write)", "wtctl files write", "client.writeFile"],
  "files.delete": ["hcm_api_write (files.delete)", "wtctl files delete", "client.deleteFile"],
  "web.pages.uploadFile": [
    "hcm_api_write (web.pages.uploadFile)",
    "wtctl files upload",
    "client.uploadFile",
  ],
  "native.lds.loadDoc": [
    "hcm_api_read (native.lds.loadDoc)",
    "wtctl doc get",
    'client.call("native.lds.loadDoc")',
  ],
  "native.lds.putDoc": [
    "hcm_api_write (native.lds.putDoc)",
    "wtctl doc put",
    'client.call("native.lds.putDoc")',
  ],
  "native.lds.deleteDoc": [
    "hcm_api_write (native.lds.deleteDoc)",
    "wtctl doc delete",
    'client.call("native.lds.deleteDoc")',
  ],
  "rpc.list": ["hcm_api_read (rpc.list)", "wtctl rpc list", "client.listRpc"],
  "rpc.describe": ["hcm_api_read (rpc.describe)", "wtctl rpc describe", "client.describeRpc"],
  "rpc.call": ["hcm_api_execute (rpc.call)", "wtctl rpc", "client.rpc"],
  "execute.script": ["hcm_script", "wtctl exec", "client.execute"],
  "agents.run": ["hcm_api_execute (agents.run)", "wtctl agent run", "client.runAgent"],
  "agents.status": ["hcm_api_read (agents.status)", "wtctl agent status", "client.agentStatus"],
  "agents.cancel": ["hcm_api_write (agents.cancel)", "wtctl agent cancel", "client.cancelAgent"],
  "logs.list": ["hcm_logs_list", "wtctl logs list", "client.listLogs"],
  "logs.read": ["hcm_logs_read", "wtctl logs read", "client.readLog"],
  "logs.search": ["hcm_logs_search", "wtctl logs search", "client.searchLogs"],
  "logs.follow": ["hcm_logs_follow", "wtctl logs follow", "client.followLog"],
  "results.read": ["hcm_result_read", "wtctl result read", "client.readResult"],
  "results.export": ["hcm_result_export", "wtctl result export", "client.exportResult"],
  "web.websocket.heartbeat": [
    "hcm_api_read (web.websocket.heartbeat)",
    "wtctl ws heartbeat",
    "client.heartbeat",
  ],
  "api.list": ["hcm_api_list", "wtctl api list", "listHcmOperations"],
  "api.describe": ["hcm_api_describe", "wtctl api describe", "describeHcmOperation"],
};
// ID внутри длинного имени через точку не трогается; точка в конце предложения — не часть имени.
const PATTERN = new RegExp(
  `(?<![\\w.])(?:${Object.keys(NAMES)
    .map((id) => id.replaceAll(".", "\\."))
    .join("|")})(?!\\w|\\.\\w)`,
  "g",
);

export type Frontend = "mcp" | "cli" | "sdk";

const FRONTEND_INDEX: Readonly<Record<Frontend, 0 | 1 | 2>> = { mcp: 0, cli: 1, sdk: 2 };

export function frontendName(id: string, frontend: Frontend): string {
  return Object.hasOwn(NAMES, id) ? (NAMES[id]?.[FRONTEND_INDEX[frontend]] ?? id) : id;
}

function renamed(text: string, frontend: Frontend): string {
  return text.replace(PATTERN, (id, offset: number, source: string) => {
    const label = frontendName(id, frontend);
    const prefix = label.indexOf(id);
    if (
      prefix > 0 &&
      offset >= prefix &&
      source.slice(offset - prefix, offset - prefix + label.length) === label
    ) {
      return id;
    }
    return label;
  });
}

function renameErrorFields(
  error: {
    readonly code: string;
    readonly message: string;
    readonly hint?: string | undefined;
    readonly details?: Readonly<Record<string, unknown>> | undefined;
  },
  frontend: Frontend,
): { readonly message: string; readonly hint: string | undefined } {
  const unknown = error.code === "UNKNOWN_OPERATION";
  const asked = error.details?.operationId;
  return {
    message: unknown ? error.message : renamed(error.message, frontend),
    hint:
      error.hint === undefined
        ? undefined
        : unknown && typeof asked === "string"
          ? unknownOperationHint(asked, (id) => frontendName(id, frontend))
          : renamed(error.hint, frontend),
  };
}

/** Тот же HcmError, где ID операций в сообщении и подсказке заменены именами вызывающего. */
export function hcmErrorInFrontendTerms(error: HcmError, frontend: Frontend): HcmError {
  const { message, hint } = renameErrorFields(error, frontend);
  return message === error.message && hint === error.hint
    ? error
    : new HcmError(error.code, message, hint, error.details, error.mutationOutcome);
}

/** Тот же отказ, где ID операций в сообщении и подсказке заменены именами вызывающего. */
export function errorInFrontendTerms(result: OperationResult, frontend: Frontend): OperationResult {
  // Пакет несёт ответы своих шагов: упавший шаг переименовывается так же.
  const steps = (result.data as { results?: unknown } | null | undefined)?.results;
  if (result.meta.operationId === "runtime.batch" && Array.isArray(steps))
    result = {
      ...result,
      data: {
        ...(result.data as object),
        results: steps.map((step: OperationResult) =>
          step && typeof step === "object" && step.meta
            ? errorInFrontendTerms(step, frontend)
            : step,
        ),
      },
    };
  // В отчёте проверки подключения причина шага тоже называет операции клиента.
  const checks = (result.data as { checks?: unknown } | null | undefined)?.checks;
  if (result.meta.operationId === "runtime.check" && Array.isArray(checks))
    result = {
      ...result,
      data: {
        ...(result.data as object),
        checks: checks.map((item: unknown) =>
          item &&
          typeof item === "object" &&
          typeof (item as { reason?: unknown }).reason === "string"
            ? {
                ...(item as object),
                reason: renamed((item as { reason: string }).reason, frontend),
              }
            : item,
        ),
      },
    };
  // Подсказка в ответе называет операции для продолжения; вызывающий знает их по своим именам.
  const stored = result.data as { hint?: unknown } | null | undefined;
  if (typeof stored?.hint === "string")
    result = {
      ...result,
      data: { ...(result.data as object), hint: renamed(stored.hint, frontend) },
    };
  const error = result.error;
  if (!error) return result;
  const { message, hint } = renameErrorFields(error, frontend);
  return {
    ...result,
    error: { ...error, message, ...(hint === undefined ? {} : { hint }) },
  };
}
