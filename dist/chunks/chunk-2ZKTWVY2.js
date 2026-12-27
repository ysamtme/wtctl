import { createRequire as __wtctlRequire } from "node:module";
const require = __wtctlRequire(import.meta.url);
import {
  boolean,
  definitionOf,
  fields,
  freezeRegistry,
  getEffectiveNativeEffect,
  getNativeOperations,
  integer,
  isStepReference,
  loginFailed,
  nativeEffect,
  object,
  operation,
  prepare,
  schema,
  string
} from "./chunk-B2YFOVPZ.js";
import {
  ArgumentError,
  WebSocketHeartbeatError,
  WsHcmApiError,
  assertXmlCharacters,
  attachCleanupError,
  buildXml,
  createPhysicalDocument,
  createPlatformXmlBuilder,
  createPlatformXmlParser,
  escapeXml,
  findXmlNode,
  isTransportFailure,
  localName,
  parsePhysicalDocumentId,
  parseUrl,
  parseValidatedXml,
  parseXml,
  rawXml,
  resolvePhysicalDocumentLocation,
  validateDbName,
  validatePlatformXmlSource
} from "./chunk-4NTTACUS.js";

// src/errors.ts
var HcmError = class extends Error {
  constructor(code, message, hint, details, mutationOutcome) {
    super(message);
    this.code = code;
    this.hint = hint;
    this.details = details;
    this.mutationOutcome = mutationOutcome;
    this.name = new.target.name;
  }
  /** Ошибка в виде error ответа. */
  toJSON() {
    return {
      code: this.code,
      message: this.message,
      retryable: false,
      ...this.hint === void 0 ? {} : { hint: this.hint },
      ...this.details === void 0 ? {} : { details: this.details },
      ...this.mutationOutcome === void 0 ? {} : { mutationOutcome: this.mutationOutcome }
    };
  }
};
function inputObject(value, label = "args") {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new HcmError(
      "INVALID_ARGUMENT",
      `${label}: нужен объект.`,
      "Нужно передать объект JSON."
    );
  return value;
}
function requiredString(value, path) {
  if (typeof value !== "string" || value.length === 0)
    throw new HcmError(
      "INVALID_ARGUMENT",
      `${path}: нужна непустая строка.`,
      "Аргументы операции описывает api.describe.",
      { path }
    );
  return value;
}
function boundedInteger(value, fallback, max, path) {
  if (value === void 0) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max)
    throw new HcmError(
      "INVALID_ARGUMENT",
      `${path}: нужно целое число от 0 до ${max}.`,
      void 0,
      { path }
    );
  return value;
}
function scalar(value, label) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "#text" in value)
    return String(value["#text"]);
  throw new HcmError("PLATFORM_RESPONSE", `В ответе сервера нет ${label}.`);
}
function oneEditApart(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) endA--, endB--;
  const restA = a.slice(start, endA);
  const restB = b.slice(start, endB);
  return Math.max(restA.length, restB.length) <= 1 || restA.length === 2 && restB.length === 2 && restA === restB[1] + restB[0];
}
function isSimilarName(known, asked) {
  return !!known && (asked.length >= 3 && known.includes(asked) || known.length >= 3 && asked.includes(known) || oneEditApart(known, asked));
}
function similarHint(names) {
  const near = [...new Set(names)].filter(Boolean).slice(0, 5);
  return near.length ? `Похожие: ${near.join(", ")}. ` : "";
}

// src/config.ts
import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
var KIB = 1024;
var MIB = 1024 * KIB;
var GIB = 1024 * MIB;
var MAX_CONFIG_BYTES = MIB;
var SETUP_HINT = "Нужно задать WTCTL_URL, WTCTL_USERNAME и WTCTL_PASSWORD (для MCP-сервера — в env его записи) или создать файл подключений: wtctl config init.";
function homeDirectory() {
  return resolve(process.env.WTCTL_HOME || join(homedir(), ".wtctl"));
}
function defaultConfigPath() {
  return join(homeDirectory(), "connections.json");
}
function readConfiguration(path) {
  let file;
  try {
    file = openSync(path, "r");
  } catch (error) {
    if (error.code === "ENOENT")
      throw new HcmError(
        "INVALID_CONFIG",
        `Файл подключений не найден: ${path}.`,
        "Нужно проверить --config и WTCTL_CONFIG или создать файл: wtctl config init."
      );
    throw new HcmError(
      "INVALID_CONFIG",
      `Файл подключений не открывается: ${path}.`,
      "Проверить права на файл."
    );
  }
  try {
    const info = fstatSync(file);
    if (!info.isFile())
      throw new HcmError("INVALID_CONFIG", `Файл подключений — не файл: ${path}.`);
    if (info.size > MAX_CONFIG_BYTES)
      throw new HcmError("INVALID_CONFIG", "Файл подключений больше 1 МиБ.");
    const bytes = Buffer.alloc(MAX_CONFIG_BYTES + 1);
    let used = 0;
    while (used < bytes.length) {
      const count = readSync(file, bytes, used, bytes.length - used, null);
      if (!count) break;
      used += count;
    }
    if (used > MAX_CONFIG_BYTES)
      throw new HcmError("INVALID_CONFIG", "Файл подключений больше 1 МиБ.");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, used));
  } finally {
    closeSync(file);
  }
}
function parseConfiguration(text4, path) {
  let value;
  try {
    value = JSON.parse(text4);
  } catch (error) {
    const position = /position (\d+)/.exec(error instanceof Error ? error.message : "")?.[1];
    const line = position === void 0 ? void 0 : text4.slice(0, Number(position)).split("\n").length;
    throw new HcmError(
      "INVALID_CONFIG",
      `Файл подключений ${path} — не JSON${line === void 0 ? "" : `: ошибка в строке ${line}`}.`,
      "Образец файла показывает wtctl config example."
    );
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new HcmError(
      "INVALID_CONFIG",
      `Файл подключений ${path} должен содержать объект JSON.`,
      "Образец файла показывает wtctl config example."
    );
  return value;
}
function bool(value, fallback, field) {
  if (value === void 0) return fallback;
  if (value === true || value === "true" || value === "1") return true;
  if (value === false || value === "false" || value === "0") return false;
  throw new HcmError("INVALID_CONFIG", `${field}: нужно true или false.`);
}
function string2(value, field) {
  if (value === void 0) return void 0;
  if (typeof value !== "string" || value.length === 0)
    throw new HcmError("INVALID_CONFIG", `${field}: нужна непустая строка.`);
  return value;
}
function object2(value, field) {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new HcmError("INVALID_CONFIG", `${field}: нужен объект.`);
  return value;
}
function integer2(fallback, minimum, maximum, unlimited = false) {
  return (value, field) => {
    if (value === void 0) return fallback;
    const parsed = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
    if (typeof parsed !== "number" || !Number.isSafeInteger(parsed) || parsed < minimum && !(unlimited && parsed === 0) || parsed > maximum)
      throw new HcmError(
        "INVALID_CONFIG",
        `${field}: нужно целое число от ${minimum} до ${maximum}${unlimited ? "; 0 — без предела" : ""}.`
      );
    return parsed;
  };
}
var folder = (value, field) => resolve(string2(value, field) ?? join(homeDirectory(), "runtime"));
var LOCAL_LIMITS = {
  resultsMaxBytes: GIB,
  resultsMaxAgeDays: 7,
  journalMaxBytes: 10 * MIB
};
var MIN_TIMEOUT_MS = 1;
var MAX_TIMEOUT_MS = 6e5;
var MIN_OUTPUT_LIMIT_BYTES = KIB;
var MAX_OUTPUT_LIMIT_BYTES = 32 * MIB;
var SETTINGS = {
  timeoutMs: ["WTCTL_TIMEOUT_MS", integer2(3e4, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS)],
  maxResponseBytes: ["WTCTL_MAX_RESPONSE_BYTES", integer2(32 * MIB, KIB, 512 * MIB)],
  outputLimitBytes: [
    "WTCTL_OUTPUT_LIMIT_BYTES",
    integer2(24 * KIB, MIN_OUTPUT_LIMIT_BYTES, MAX_OUTPUT_LIMIT_BYTES)
  ],
  runtimeDir: ["WTCTL_RUNTIME_DIR", folder],
  resultsMaxBytes: [
    "WTCTL_RESULTS_MAX_BYTES",
    integer2(LOCAL_LIMITS.resultsMaxBytes, KIB, 1024 * GIB, true)
  ],
  resultsMaxAgeDays: [
    "WTCTL_RESULTS_MAX_AGE_DAYS",
    integer2(LOCAL_LIMITS.resultsMaxAgeDays, 1, 3650, true)
  ],
  journalMaxBytes: [
    "WTCTL_JOURNAL_MAX_BYTES",
    integer2(LOCAL_LIMITS.journalMaxBytes, KIB, GIB, true)
  ]
};
var OWN_FIELDS = ["baseUrl", "username", "password", "permissions"];
function parseBaseUrl(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new HcmError(
      "INVALID_CONFIG",
      "Адрес сервера должен быть полным: http://сервер:порт или https://сервер."
    );
  }
  if (!/^(https?:)$/.test(url.protocol) || url.username || url.password || url.search || url.hash || url.href.includes("?") || url.href.includes("#"))
    throw new HcmError(
      "INVALID_CONFIG",
      "Адрес сервера: только http или https, без имени и пароля, без ? и #."
    );
  return url.href;
}
function validateConnectionName(name2, hint) {
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(name2))
    throw new HcmError(
      "INVALID_CONFIG",
      "Имя подключения: до 64 латинских букв, цифр и знаков . _ -",
      hint
    );
  return name2;
}
function parseEnvName(value, field) {
  const envName = string2(value, field);
  if (envName !== void 0 && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(envName))
    throw new HcmError("INVALID_CONFIG", `${field}: это не имя переменной окружения.`);
  return envName;
}
function credential(profile, field, globalOverrides) {
  const envName = parseEnvName(profile[`${field}Env`], `${field}Env`);
  const global = globalOverrides ? process.env[`WTCTL_${field.toUpperCase()}`] : void 0;
  if (global !== void 0 || envName === void 0) return string2(global ?? profile[field], field);
  const value = process.env[envName];
  if (!value)
    throw new HcmError(
      "INVALID_CONFIG",
      `Переменная ${envName} из ${field}Env не задана или пуста.`,
      "Нужно задать её в окружении процесса; у MCP-сервера — в env его записи."
    );
  return value;
}
function loadConfig(options = {}) {
  return loadConfigWithDefaults(options);
}
function loadConfigWithDefaults(options = {}, defaults = {}) {
  const settings = object2(options.settings ?? {}, "settings");
  for (const key of Object.keys(settings))
    if (!Object.hasOwn(SETTINGS, key) && !OWN_FIELDS.includes(key))
      throw new HcmError(
        "INVALID_CONFIG",
        `settings.${key}: такого поля нет.`,
        `Поля settings: ${[...OWN_FIELDS, ...Object.keys(SETTINGS)].join(", ")}.`
      );
  const standalone = settings.baseUrl !== void 0;
  if (standalone && options.configPath !== void 0)
    throw new HcmError(
      "INVALID_CONFIG",
      "settings.baseUrl задаёт подключение целиком, а configPath называет файл подключений.",
      "Нужно оставить что-то одно: settings.baseUrl или configPath."
    );
  const explicit = options.configPath ?? process.env.WTCTL_CONFIG;
  const own = standalone ? void 0 : OWN_FIELDS.find((key) => settings[key] !== void 0);
  if (own !== void 0)
    throw new HcmError(
      "INVALID_CONFIG",
      `settings.${own}: адрес, учётные данные и права подключения из файла или переменных кодом не меняются.`,
      "Отдельное подключение задаёт settings с baseUrl, а с ним username, password и permissions."
    );
  const path = standalone ? void 0 : explicit ?? (process.env.WTCTL_URL === void 0 && existsSync(defaultConfigPath()) ? defaultConfigPath() : void 0);
  let document = {};
  if (path !== void 0) {
    let text4;
    try {
      text4 = readConfiguration(path);
    } catch (error) {
      if (error instanceof HcmError) throw error;
      throw new HcmError(
        "INVALID_CONFIG",
        `Файл подключений не читается: ${path}.`,
        "Файл должен быть текстом UTF-8."
      );
    }
    document = parseConfiguration(text4, path);
  }
  let name2 = options.connection;
  let chosen = "Имя задано в --connection или аргументе connection.";
  if (name2 === void 0 && !standalone) {
    name2 = process.env.WTCTL_CONNECTION;
    chosen = "Имя взято из переменной WTCTL_CONNECTION.";
    if (name2 === void 0) {
      name2 = string2(document.defaultConnection, "defaultConnection");
      chosen = "Имя взято из defaultConnection файла.";
    }
  }
  if (name2 === void 0) {
    name2 = "default";
    chosen = "Имя по умолчанию: --connection, WTCTL_CONNECTION и defaultConnection не заданы.";
  }
  validateConnectionName(name2, chosen);
  let profile = standalone ? settings : {};
  const globalOverrides = !standalone && document.connections === void 0;
  if (document.connections !== void 0) {
    const connections = object2(document.connections, "connections");
    if (!Object.hasOwn(connections, name2) || connections[name2] === void 0)
      throw new HcmError(
        "UNKNOWN_CONNECTION",
        `В файле подключений ${path} нет подключения ${name2}. ${chosen}`,
        `Есть: ${Object.keys(connections).slice(0, 20).join(", ") || "ни одного"}. Имя задают --connection, WTCTL_CONNECTION или defaultConnection файла; первое заданное сильнее.`,
        { connection: name2 }
      );
    profile = object2(connections[name2], "connection");
  } else if (Object.keys(document).length > 0) profile = document;
  const baseUrl = string2(
    (globalOverrides ? process.env.WTCTL_URL : void 0) ?? profile.baseUrl,
    "baseUrl"
  );
  if (baseUrl === void 0)
    throw path === void 0 ? new HcmError("NOT_CONFIGURED", "Подключение к серверу не настроено.", SETUP_HINT) : new HcmError(
      "INVALID_CONFIG",
      `В подключении ${name2} не задан адрес сервера (baseUrl).`,
      "Образец файла показывает wtctl config example."
    );
  const normalizedUrl = parseBaseUrl(baseUrl);
  const username = credential(profile, "username", globalOverrides);
  const password = options.password ?? credential(profile, "password", globalOverrides);
  if (username === void 0 !== (password === void 0))
    throw new HcmError(
      "INVALID_CONFIG",
      `Имя пользователя и пароль задают вместе: не задан${username === void 0 ? "о имя пользователя" : " пароль"}.`,
      globalOverrides ? "Переменные WTCTL_USERNAME и WTCTL_PASSWORD." : standalone ? "Поля username и password в settings." : "Поля username и password подключения либо переменные, названные в usernameEnv и passwordEnv."
    );
  const permissions = profile.permissions === void 0 ? {} : object2(profile.permissions, "permissions");
  const values = Object.fromEntries(
    Object.entries(SETTINGS).map(([field, [variable, parse]]) => {
      const explicitValue = settings[field] ?? process.env[variable] ?? profile[field];
      const fallback = field === "outputLimitBytes" ? defaults.outputLimitBytes : void 0;
      return [field, parse(explicitValue ?? fallback, `${field} (${variable})`)];
    })
  );
  const config = {
    name: name2,
    baseUrl: normalizedUrl,
    ...username === void 0 ? {} : { username },
    ...password === void 0 ? {} : { password },
    ...values,
    permissions: {
      write: bool(
        (globalOverrides ? process.env.WTCTL_ALLOW_WRITE : void 0) ?? permissions.write,
        false,
        "permissions.write"
      ),
      execute: bool(
        (globalOverrides ? process.env.WTCTL_ALLOW_EXECUTE : void 0) ?? permissions.execute,
        false,
        "permissions.execute"
      )
    }
  };
  const origin = standalone ? "settings" : path === void 0 ? "environment" : { listed: !globalOverrides, named: explicit !== void 0 };
  origins.set(config, origin);
  rememberCopy(copyKey(config), origin);
  return config;
}
var origins = /* @__PURE__ */ new WeakMap();
var MAX_COPIES = 256;
var copies = /* @__PURE__ */ new Map();
var copyKey = (config) => `${config.name}
${config.baseUrl}`;
function rememberCopy(key, origin) {
  copies.delete(key);
  copies.set(key, origin);
  if (copies.size > MAX_COPIES) {
    const oldest = copies.keys().next().value;
    if (oldest !== void 0) copies.delete(oldest);
  }
}
var servedByMcp = /* @__PURE__ */ new WeakSet();
function markServedByMcp(config) {
  servedByMcp.add(config);
  return config;
}
function permissionHint(config, right) {
  const origin = origins.get(config) ?? copies.get(copyKey(config));
  const field = `permissions.${right}: true`;
  const variable = `WTCTL_ALLOW_${right.toUpperCase()}=true`;
  const restart = servedByMcp.has(config) ? " MCP-сервер видит правку после перезапуска." : "";
  if (origin === void 0)
    return `Право ${right} включает владелец подключения в его настройках (permissions.${right}).${restart}`;
  if (origin === "settings")
    return `Право ${right} подключению из settings даёт settings.${field} в loadConfig.`;
  let where = `переменная ${variable} рядом с WTCTL_URL (у MCP-сервера — в env его записи)`;
  if (origin !== "environment") {
    const file = origin.named ? "в файле подключений из --config или WTCTL_CONFIG" : "в файле подключений (путь показывает wtctl config path)";
    const target2 = config.name.startsWith("-") ? `--connection=${config.name}` : config.name;
    const command = origin.named ? `wtctl --config ФАЙЛ config set ${target2} --${right} true` : `wtctl config set ${target2} --${right} true`;
    where = origin.listed ? `${command} или ${field} у подключения ${config.name} ${file}` : `${field} ${file} или переменная ${variable}`;
  }
  return `Право ${right} включает владелец подключения: ${where}.${restart}`;
}
function configExample() {
  return {
    defaultConnection: "dev",
    connections: {
      dev: {
        baseUrl: "http://localhost:8088/",
        usernameEnv: "WTCTL_USERNAME",
        passwordEnv: "WTCTL_PASSWORD",
        permissions: { write: false, execute: false }
      }
    }
  };
}
function withConnection(document, connection, replace) {
  const connections = document.connections === void 0 ? {} : object2(document.connections, "connections");
  if (document.connections === void 0 && Object.keys(document).length > 0)
    throw new HcmError(
      "INVALID_CONFIG",
      "Файл подключений записан в старом виде, без списка connections.",
      "Нужно перенести его содержимое в connections по образцу wtctl config example или указать другой файл."
    );
  validateConnectionName(connection.name);
  if (Object.hasOwn(connections, connection.name) && connections[connection.name] !== void 0 && !replace)
    throw new HcmError(
      "CONNECTION_EXISTS",
      `Подключение ${connection.name} уже есть в файле.`,
      "Нужно выбрать другое имя (--name) или заменить подключение: --force."
    );
  const normalizedUrl = parseBaseUrl(connection.baseUrl);
  return {
    defaultConnection: typeof document.defaultConnection === "string" ? document.defaultConnection : connection.name,
    ...Object.fromEntries(
      Object.entries(document).filter(
        ([key]) => key !== "defaultConnection" && key !== "connections"
      )
    ),
    connections: {
      ...connections,
      [connection.name]: {
        baseUrl: normalizedUrl,
        username: connection.username,
        ...connection.passwordEnv === void 0 ? { password: connection.password } : { passwordEnv: connection.passwordEnv },
        permissions: { write: connection.write, execute: connection.execute }
      }
    }
  };
}
function credentialSource(profile, field) {
  const envName = parseEnvName(profile[`${field}Env`], `${field}Env`);
  if (envName !== void 0) return { source: "env", envName };
  if (string2(profile[field], field) !== void 0) return { source: "file" };
  return { source: "none" };
}
function summarizeConnection(name2, profile, isDefault) {
  validateConnectionName(name2);
  const rawBaseUrl = string2(profile.baseUrl, `${name2}.baseUrl`);
  if (rawBaseUrl === void 0)
    throw new HcmError(
      "INVALID_CONFIG",
      `В подключении ${name2} не задан адрес сервера (baseUrl).`,
      "Образец файла показывает wtctl config example."
    );
  const baseUrl = parseBaseUrl(rawBaseUrl);
  const permissions = profile.permissions === void 0 ? {} : object2(profile.permissions, `${name2}.permissions`);
  const user = credentialSource(profile, "username");
  const pass = credentialSource(profile, "password");
  return {
    name: name2,
    default: isDefault,
    baseUrl,
    permissions: {
      write: bool(permissions.write, false, `${name2}.permissions.write`),
      execute: bool(permissions.execute, false, `${name2}.permissions.execute`)
    },
    credentials: {
      username: user.source,
      ...user.envName === void 0 ? {} : { usernameEnv: user.envName },
      password: pass.source,
      ...pass.envName === void 0 ? {} : { passwordEnv: pass.envName }
    }
  };
}
function listConnections(document) {
  if (document.connections === void 0) {
    if (Object.keys(document).length === 0) return { connections: [] };
    const legacyName = string2(document.defaultConnection, "defaultConnection") ?? "default";
    return {
      defaultConnection: legacyName,
      legacy: true,
      connections: [summarizeConnection(legacyName, document, true)]
    };
  }
  const connections = object2(document.connections, "connections");
  const configuredDefault = string2(document.defaultConnection, "defaultConnection");
  const effectiveDefault = configuredDefault ?? "default";
  const hasDefault = Object.hasOwn(connections, effectiveDefault) && connections[effectiveDefault] !== void 0;
  return {
    ...hasDefault ? { defaultConnection: effectiveDefault } : {},
    connections: Object.entries(connections).map(
      ([name2, raw]) => summarizeConnection(
        name2,
        object2(raw, `connections.${name2}`),
        hasDefault && name2 === effectiveDefault
      )
    )
  };
}
function updateConnection(document, name2, patch, path) {
  if (document.connections === void 0)
    throw new HcmError(
      "INVALID_CONFIG",
      "Файл подключений записан в старом виде, без списка connections.",
      "Нужно перенести его содержимое в connections по образцу wtctl config example или указать другой файл."
    );
  const connections = object2(document.connections, "connections");
  const existingDefault = string2(document.defaultConnection, "defaultConnection");
  const target2 = name2 ?? existingDefault ?? (Object.hasOwn(connections, "default") && connections.default !== void 0 ? "default" : void 0);
  if (target2 === void 0)
    throw new HcmError(
      "INVALID_CONFIG",
      "Не указано имя подключения.",
      `Есть: ${Object.keys(connections).slice(0, 20).join(", ") || "ни одного"}. Нужно передать имя подключения аргументом или через --connection.`
    );
  validateConnectionName(target2);
  if (!Object.hasOwn(connections, target2) || connections[target2] === void 0)
    throw new HcmError(
      "UNKNOWN_CONNECTION",
      `В файле подключений ${path} нет подключения ${target2}.`,
      `Есть: ${Object.keys(connections).slice(0, 20).join(", ") || "ни одного"}.`,
      { connection: target2 }
    );
  const current = object2(connections[target2], `connections.${target2}`);
  const currentPermissions = current.permissions === void 0 ? {} : object2(current.permissions, `${target2}.permissions`);
  const nextProfile = { ...current };
  if (patch.baseUrl !== void 0) nextProfile.baseUrl = parseBaseUrl(patch.baseUrl);
  if (patch.write !== void 0 || patch.execute !== void 0) {
    nextProfile.permissions = {
      ...currentPermissions,
      ...patch.write === void 0 ? {} : { write: patch.write },
      ...patch.execute === void 0 ? {} : { execute: patch.execute }
    };
  }
  const updatedSettings = {};
  for (const [field, [variable, parse]] of Object.entries(SETTINGS)) {
    const given = patch[field];
    if (given === void 0) continue;
    const parsed = field === "runtimeDir" ? string2(given, `runtimeDir (${variable})`) : parse(given, `${field} (${variable})`);
    nextProfile[field] = parsed;
    updatedSettings[field] = parsed;
  }
  const nextDefault = patch.makeDefault ? target2 : existingDefault;
  const nextConnections = {
    ...connections,
    [target2]: nextProfile
  };
  const nextDocument = {
    ...document,
    ...nextDefault === void 0 ? {} : { defaultConnection: nextDefault },
    connections: nextConnections
  };
  const effectiveDefault = nextDefault ?? "default";
  const hasDefault = Object.hasOwn(nextConnections, effectiveDefault) && nextConnections[effectiveDefault] !== void 0;
  const summary2 = {
    ...summarizeConnection(target2, nextProfile, hasDefault && target2 === effectiveDefault),
    ...updatedSettings
  };
  return {
    document: nextDocument,
    connection: summary2,
    ...hasDefault ? { defaultConnection: effectiveDefault } : {}
  };
}
function removeConnection(document, name2, path) {
  if (document.connections === void 0)
    throw new HcmError(
      "INVALID_CONFIG",
      "Файл подключений записан в старом виде, без списка connections.",
      "Нужно перенести его содержимое в connections по образцу wtctl config example или указать другой файл."
    );
  const connections = object2(document.connections, "connections");
  validateConnectionName(name2);
  if (!Object.hasOwn(connections, name2) || connections[name2] === void 0)
    throw new HcmError(
      "UNKNOWN_CONNECTION",
      `В файле подключений ${path} нет подключения ${name2}.`,
      `Есть: ${Object.keys(connections).slice(0, 20).join(", ") || "ни одного"}.`,
      { connection: name2 }
    );
  const existingDefault = string2(document.defaultConnection, "defaultConnection");
  const effectiveBefore = existingDefault ?? "default";
  const wasDefault = effectiveBefore === name2;
  const removed = summarizeConnection(
    name2,
    object2(connections[name2], `connections.${name2}`),
    wasDefault
  );
  const nextConnections = {};
  for (const [key, value] of Object.entries(connections)) {
    if (key === name2 || value === void 0) continue;
    if (key === "__proto__") {
      Object.defineProperty(nextConnections, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true
      });
    } else {
      nextConnections[key] = value;
    }
  }
  const remaining = Object.keys(nextConnections);
  let nextDefault;
  if (remaining.length === 0) {
    nextDefault = void 0;
  } else if (existingDefault !== void 0 && (!Object.hasOwn(nextConnections, existingDefault) || nextConnections[existingDefault] === void 0) || existingDefault === void 0 && name2 === "default") {
    nextDefault = remaining[0];
  } else {
    nextDefault = existingDefault;
  }
  const restDocument = Object.fromEntries(
    Object.entries(document).filter(
      ([key]) => key !== "defaultConnection" && key !== "connections"
    )
  );
  const nextDocument = {
    ...nextDefault === void 0 ? {} : { defaultConnection: nextDefault },
    ...restDocument,
    connections: nextConnections
  };
  const effectiveDefault = nextDefault ?? "default";
  const hasDefault = Object.hasOwn(nextConnections, effectiveDefault) && nextConnections[effectiveDefault] !== void 0;
  return {
    document: nextDocument,
    removed,
    ...hasDefault ? { defaultConnection: effectiveDefault } : {},
    remaining
  };
}

// src/server-value.ts
function rpcArgument(value) {
  if (value === null) return { valueType: "null", lexicalValue: "" };
  if (typeof value === "string") return { valueType: "string", lexicalValue: value };
  if (typeof value === "boolean") return { valueType: "bool", lexicalValue: value ? "1" : "0" };
  if (typeof value === "number" && Number.isSafeInteger(value))
    return { valueType: "integer", lexicalValue: String(value) };
  throw new HcmError(
    "INVALID_RPC_ARGUMENT",
    "Такой аргумент функции задаётся явно: {valueType, lexicalValue}. Так передают дробные и большие числа, даты, объекты и XML."
  );
}
function object3(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error();
  return value;
}
function blank(value) {
  return value === void 0 || typeof value === "string" && value.trim() === "";
}
function exactKeys(node, allowed) {
  if (Object.keys(node).some((key) => !allowed.includes(key))) throw new Error();
}
function isType(value, type) {
  return typeof value === "string" && value.toLowerCase() === type;
}
function wrapper(value, child) {
  const node = object3(value);
  if (!blank(node["#text"]) || Object.keys(node).some((key) => {
    if (key === child || key === "#text") return false;
    return !/^@_xmlns(?::[A-Za-z_][\w.-]*)?$/.test(key) || typeof node[key] !== "string" || node[key].length > 1024;
  }))
    throw new Error();
  return node[child];
}
function typedText(value, type) {
  const node = object3(value);
  exactKeys(node, ["@_VALUE-TYPE", "#text"]);
  if (!isType(node["@_VALUE-TYPE"], type)) throw new Error();
  const text4 = node["#text"] ?? "";
  if (typeof text4 !== "string") throw new Error();
  return text4;
}
function strictResponse(response) {
  const rpc = object3(response);
  exactKeys(rpc, ["xml", "valueType", "lexicalValue"]);
  return { rpc, result: object3(wrapper(wrapper(rpc.xml, "ResultData"), "Result")) };
}
var SCRIPT_VALUE_HINT = "В RESULT возвращать только простые значения, массивы и обычные объекты: строки как x + '' (не String()), даты через StrDate(d) или StrXmlDate(d), элементы и документы XML (XmElem, XmDoc) как отдельные поля или elem.Xml; управляющие символы (< 0x20) и двоичные строки очищать или передавать через Base64Encode.";
function decodeRpcValue(value, depth = 0) {
  if (depth > 64)
    throw new HcmError("SCRIPT_RESPONSE", "Результат вложен глубже 64 уровней.", SCRIPT_VALUE_HINT);
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new HcmError(
      "SCRIPT_RESPONSE",
      "В результате нет элемента с VALUE-TYPE.",
      SCRIPT_VALUE_HINT
    );
  const node = value;
  const typeValue = node["@_VALUE-TYPE"];
  if (typeof typeValue !== "string" || typeValue === "")
    throw new HcmError(
      "SCRIPT_RESPONSE",
      "В результате есть элемент XML без типа.",
      SCRIPT_VALUE_HINT
    );
  const type = typeValue.toLowerCase();
  const children2 = Object.keys(node).filter((key) => !key.startsWith("@_") && key !== "#text");
  const text4 = node["#text"] ?? "";
  if (typeof text4 !== "string")
    throw new HcmError("SCRIPT_RESPONSE", "Значение в результате — не текст.", SCRIPT_VALUE_HINT);
  if (["array", "object", "null", "undefined"].includes(type) && text4.trim() !== "")
    throw new HcmError(
      "SCRIPT_RESPONSE",
      "В массиве, объекте или null результата есть посторонний текст.",
      SCRIPT_VALUE_HINT
    );
  if (type === "array") {
    if (children2.some((key) => key !== "e"))
      throw new HcmError(
        "SCRIPT_RESPONSE",
        "В массиве результата есть посторонние элементы.",
        SCRIPT_VALUE_HINT
      );
    const items = node.e === void 0 ? [] : Array.isArray(node.e) ? node.e : [node.e];
    return items.map((item) => decodeRpcValue(item, depth + 1));
  }
  if (type === "object") {
    return Object.fromEntries(children2.map((key) => [key, decodeRpcValue(node[key], depth + 1)]));
  }
  if (type === "null" || type === "undefined") {
    if (children2.length !== 0)
      throw new HcmError(
        "SCRIPT_RESPONSE",
        "В значении null результата есть вложенные элементы.",
        SCRIPT_VALUE_HINT
      );
    return null;
  }
  if (!["string", "integer", "real", "bool", "date"].includes(type))
    throw new HcmError(
      "SCRIPT_RESPONSE",
      "В результате есть значение неподдерживаемого типа (VALUE-TYPE).",
      SCRIPT_VALUE_HINT
    );
  if (children2.length !== 0)
    throw new HcmError(
      "SCRIPT_RESPONSE",
      "В простом значении результата есть вложенные элементы.",
      SCRIPT_VALUE_HINT
    );
  return text4;
}
function rpcValue(response) {
  try {
    return { value: decodeRpcValue(findXmlNode(response, "Result")) };
  } catch (error) {
    if (error instanceof HcmError && error.code === "SCRIPT_RESPONSE") return response;
    throw error;
  }
}

// src/write-outcome.ts
function refusedAtDoor(error) {
  return error instanceof WsHcmApiError && error.status === 401 || loginFailed(error);
}
var WriteOutcome = class {
  marks = 0;
  confirmed = false;
  ids = {};
  /** Перед запросом, способным изменить сервер; возвращает снятие этой отметки. */
  sending() {
    this.marks++;
    let withdrawn = false;
    return () => {
      if (!withdrawn) this.marks--;
      withdrawn = true;
    };
  }
  /**
   * Запись или запуск на сервере уже подтверждены его ответом: последующий сбой (например,
   * таймаут ожидания) не должен возвращать indeterminate.
   */
  confirm() {
    if (this.marks > 0) this.confirmed = true;
  }
  /** Значение undefined ничего не стирает. */
  note(ids) {
    for (const [key, value] of Object.entries(ids))
      if (value !== void 0) this.ids[key] = value;
  }
  /**
   * Первая подходящая строка: нет ошибки или чтение — исхода нет; отказ на входе, неснятая
   * отметка; иначе not_sent.
   */
  verdict(effect, error) {
    const { mutationId, objectId, executionId, threadId } = this.ids;
    const exactIds = {
      ...mutationId !== void 0 && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(mutationId) ? { mutationId } : {},
      ...objectId !== void 0 && /^(?:[0-9]{1,20}|0[xX][0-9a-fA-F]{1,16})$/.test(objectId) && BigInt(objectId) <= 0xffffffffffffffffn ? { objectId } : {},
      ...executionId !== void 0 && /^hcm_inline_[a-f0-9]{32}$/.test(executionId) ? { executionId } : {},
      ...threadId !== void 0 && /^-?\d{1,20}$/.test(threadId) ? { threadId } : {}
    };
    const sent = effect !== "read" && this.marks > 0;
    const verdict = { sent, ids: { ...this.ids }, exactIds };
    if (error === void 0 || effect === "read") return verdict;
    const turnedAway = error instanceof HcmError && (error.code === "RPC_SERVER_ONLY" || error.code === "UNKNOWN_RPC_TARGET");
    const mutationOutcome = sent && !turnedAway ? this.confirmed ? "confirmed" : "indeterminate" : "not_sent";
    const refusedAfterSend = mutationOutcome === "indeterminate" && refusedAtDoor(error);
    return { ...verdict, mutationOutcome, ...refusedAfterSend && { refusedAfterSend } };
  }
};

// src/operations/native.ts
function setOwnProperty(target2, key, value) {
  if (key === "__proto__")
    Object.defineProperty(target2, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    });
  else target2[key] = value;
}
function withoutXmlFormatting(value) {
  if (Array.isArray(value)) {
    let copy2;
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      const next = withoutXmlFormatting(item);
      if (copy2 !== void 0) {
        copy2[i] = next;
      } else if (next !== item) {
        copy2 = value.slice(0, i);
        copy2.push(next);
      }
    }
    return copy2 ?? value;
  }
  if (!value || typeof value !== "object" || value instanceof Uint8Array) return value;
  const record2 = value;
  let copy;
  const keys = Object.keys(record2);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const child = record2[key];
    if (key === "@_xmlns" || key === "#text" && typeof child === "string" && child.trim() === "") {
      if (copy === void 0) {
        copy = {};
        for (let j = 0; j < i; j++) {
          const prevKey = keys[j];
          setOwnProperty(copy, prevKey, record2[prevKey]);
        }
      }
      continue;
    }
    const next = typeof child === "string" && /^\s*\n[ \t]+$/.test(child) ? "" : withoutXmlFormatting(child);
    if (copy !== void 0) {
      setOwnProperty(copy, key, next);
    } else if (next !== child) {
      copy = {};
      for (let j = 0; j < i; j++) {
        const prevKey = keys[j];
        setOwnProperty(copy, prevKey, record2[prevKey]);
      }
      setOwnProperty(copy, key, next);
    }
  }
  return copy ?? value;
}
function uploadedFile(answer) {
  if (answer === null || typeof answer !== "object" || Array.isArray(answer)) return answer;
  const data2 = answer;
  if (typeof data2.Url === "string" && data2.Url) {
    const url = `x-local://share/uploaded_files/${data2.Url}`;
    const { Url: _, ...rest } = data2;
    return { ...rest, url, folderUrl: url.slice(0, url.lastIndexOf("/")) };
  }
  return answer;
}
function uploadFailure(error) {
  if (!(error instanceof WsHcmApiError)) return error;
  if (error.details?.chunkFailed === true) {
    const joining = error.status === 503;
    return new HcmError(
      "PLATFORM_HTTP",
      joining ? "Сервер не собрал файл из частей (HTTP 503)." : `Сервер не записал часть файла (HTTP ${error.status}).`,
      `Загрузку повторить целиком.${joining ? " Если сборка упала, причина — в строке ERROR[upload_big_file] лога xhttp: последние строки показывает logs.follow." : ""}`,
      { status: error.status }
    );
  }
  if (error.details?.uploadRefused !== true) return error;
  const reason = error.details.reason;
  return new HcmError(
    "UPLOAD_REFUSED",
    typeof reason === "string" ? reason : `Сервер не принял файл в загрузку (HTTP ${error.status}). Причину он пишет только в свой лог xhttp за сегодня: последние строки показывает logs.follow.`,
    "Сервер принимает в загрузку только имена из своей политики загрузки (resource_sec.json): обычно .txt, .xml, .zip, документы и картинки; .js, .json, .css, .html, .svg, .bin и имена без расширения — нет. Файл по своему адресу записывает files.write."
  );
}
function asyncStatus(answer) {
  if (answer === null || typeof answer !== "object" || Array.isArray(answer)) return answer;
  const data2 = answer;
  if (data2.ResultData !== void 0)
    try {
      const decoded = rpcValue(data2);
      if (decoded !== data2) {
        const { ResultData: _typed, ...state } = data2;
        return { ...state, ...decoded };
      }
    } catch {
    }
  return answer;
}
var createFromXml = async ({ server }, args, { outcome }) => {
  const aside = new WriteOutcome();
  const created = await createPhysicalDocument(
    {
      getNewObjectId: async (request) => ({
        data: await server.call("native.lds.getNewObjectId", request, aside)
      }),
      putDoc: async ({ data: data2, ...request }) => {
        outcome.note({ url: request.url, objectId: parsePhysicalDocumentId(request.url) });
        return {
          data: await server.call("native.lds.putDoc", { ...request, data: data2.xml }, outcome)
        };
      },
      loadDoc: async (request) => ({ data: await server.call("native.lds.loadDoc", request) }),
      deleteDoc: (request) => server.call("native.lds.deleteDoc", request, aside)
    },
    {
      ...args.dbName === void 0 ? {} : { dbName: args.dbName },
      ...args.writeDocInfo === void 0 ? {} : { writeDocInfo: args.writeDocInfo },
      ...args.skipActions === void 0 ? {} : { skipActions: args.skipActions },
      ...args.neverSaved === void 0 ? {} : { neverSaved: args.neverSaved },
      document: ({ objectId }) => rawXml(args.documentXmlTemplate.replaceAll("{{objectId}}", objectId))
    }
  );
  return { objectId: created.objectId, url: created.url, document: created.loadResponse.data };
};
var inRuntime = [
  {
    id: "native.physicalDocuments.createFromXml",
    profile: "native",
    group: "physicalDocuments",
    method: "createFromXml",
    title: "Создать документ из XML",
    description: "Выделить ID, подставить его вместо {{objectId}} в documentXmlTemplate, сохранить через PutDoc и сверить ID корня через LoadDoc. Обработка XMD, как в клиенте администратора, не воспроизводится.",
    effect: "write",
    inputSchema: {
      type: "object",
      properties: {
        documentXmlTemplate: { type: "string" },
        dbName: { type: "string" },
        writeDocInfo: { type: "boolean" },
        skipActions: { type: "boolean" },
        neverSaved: { type: "boolean" }
      },
      required: ["documentXmlTemplate"],
      additionalProperties: false
    }
  }
];
var FACES = {
  // Тема tasks.
  "web.spxml.callMethodAsync": {
    summary: "Запустить функцию библиотеки фоновой задачей; ответ содержит TrackingID.",
    details: "target — «библиотека.функция». Удобнее rpc.call с async:true: он принимает обычные значения аргументов."
  },
  "web.spxml.getAsyncMethodStatus": {
    summary: "Состояние задачи по TrackingID. Итог выдаётся один раз: его нужно сохранить и больше не опрашивать.",
    details: "trackingId — как в ответе запуска: 0x… или десятичный. Пока задача идёт, IsRunning «1»; у завершённой IsRunning «0» и value — её результат, как у обычного rpc.call. После такого ответа сервер запись о задаче удаляет: второй раз результат не получить. Опрашивать не чаще четырёх раз в секунду.",
    answer: asyncStatus
  },
  "web.spxml.getBackgroundTasksByName": {
    summary: "Найти задачи по имени библиотеки и функции.",
    details: "В списке бывают задачи других пользователей: совпадение имени не значит, что задача своя. Недавно завершённые задачи остаются в списке вместе с итогом."
  },
  "web.spxml.killAsyncMethod": {
    summary: "Попросить сервер остановить задачу.",
    details: "Уже сделанные изменения не откатываются. Остановка завершённой задачи не гарантирована."
  },
  // Тема files.
  "web.pages.uploadFile": {
    summary: "Загрузить файл в папку загрузок сервера; ответ содержит его адрес.",
    details: 'filename — имя без пути; data — текст или {base64:"…"}. Ответ: url — адрес файла, folderUrl — папка, которую сервер создал для него.',
    answer: uploadedFile,
    failure: uploadFailure
  },
  "web.pages.uploadChunk": {
    summary: "Загрузить одну часть большого файла.",
    details: "fileId — 32 шестнадцатеричных знака, его выбирает вызывающий. Части идут по порядку, последняя собирает файл. Ответ сервера не доказывает, что часть сохранена. При ошибке на последней части вслепую повторять нельзя: адрес итогового файла может остаться неизвестным.",
    failure: uploadFailure
  },
  "web.pages.clearUploadChunks": {
    summary: "Удалить загруженные части файла.",
    details: "Удаляет части с 0 по chunksTotal − 1 для заданного fileId. Сервер не проверяет, кто создал этот ID; пустой ответ не доказывает, что части удалены."
  },
  // Тема documents.
  "native.lds.loadDoc": {
    summary: "Прочитать документ по адресу; приходит разобранным в JSON.",
    details: "Документ приходит разобранным: data.Data.<тип объекта>. Повторяемый элемент из одного элемента здесь объект, а не список. Даты записаны как на сервере, со смещением +00:00: это местное время сервера. tryLock:true меняет состояние блокировки документа и требует права write. Текст XML того же документа отдаёт files.read по тому же адресу.",
    usualCause: "по этому адресу ничего нет"
  },
  "native.lds.putDoc": {
    summary: "Сохранить документ по адресу из текста XML.",
    details: "data — текст XML всего документа; он заменяет документ целиком. writeDocInfo:true — сервер обновляет дату и автора изменения; без него они остаются как в тексте, и поиск по modification_date правку не видит. neverSaved:true — документ записывается впервые (так пишет новый объект objects.create). skipActions:true отключает обработку, которую сервер выполняет перед сохранением. Чужую правку операция не замечает: fingerprint из objects.get нужно сверять до записи самому."
  },
  "native.lds.deleteDoc": {
    summary: "Удалить документ по адресу.",
    details: "strictDelete:true требует, чтобы документ существовал."
  },
  "native.lds.getNewObjectId": {
    summary: "Выделить новый ID объекта; каждый вызов расходует ID.",
    details: "ObjectID — новый ID десятичной записью; остальные операции принимают его и так, и в записи 0x…."
  },
  "native.physicalDocuments.createFromXml": {
    run: createFromXml,
    summary: "Создать документ из готового XML; новый ID подставляется вместо {{objectId}}.",
    details: "documentXmlTemplate — текст XML документа с {{objectId}} на месте ID. После записи документ перечитывается, и его ID сверяется. Обработчики, которые админка выполняет при создании, не запускаются."
  },
  // Тема server.
  "native.spxml2.getAppInfo": {
    summary: "Каталоги, типы объектов, общие документы и настройки приложения.",
    details: "Ответ большой и сохраняется целиком. Каталоги — databases[i].catalogs: {id, form_url, object_type}; основная база названа в default_db_name. Типы и их каталоги короче показывает schema.types."
  },
  "anonymous.diagnostics.portal": {
    summary: "Отвечает ли портал."
  },
  "anonymous.diagnostics.xhttpInfo": {
    summary: "Служебная страница /xhttp_info.",
    details: "Ответ — страница HTML со сведениями о сборке сервера."
  },
  "web.websocket.heartbeat": {
    summary: "Отвечает ли служба WebSocket.",
    details: "Одна проверка: соединение, служебное сообщение, ответ. heartbeatObserved:true — служба ответила.",
    // Коды WS_* переводятся здесь; основные операции должны вызывать heartbeat через pipeline.invoke.
    failure: (error) => error instanceof WebSocketHeartbeatError ? new HcmError(error.errorCode, error.message, error.hint, error.details) : error
  },
  // Тема forms.
  "native.spxml2.getForm": {
    summary: "Текст формы (.xmd, .xms) по адресу."
  },
  "web.pages.getScreenForm": {
    summary: "Текст экранной формы по адресу."
  },
  "web.pages.getUiText": {
    summary: "Тексты интерфейса."
  },
  "native.resources.getImage": {
    summary: "Картинка ресурса по ID."
  },
  "native.resources.getCompoundResource": {
    summary: "Вложение составного документа.",
    details: "Источник — url (адрес HTML-файла: x-local:// или x-app://) либо docUrl (x-local://, x-app:// или x-db-obj://) вместе с elemPath (строковое поле документа; начинается с имени корневого элемента: presence_state.name). resId — обязательный ID вложения compound-attc."
  }
};
var nativeOperations = [...getNativeOperations(), ...inRuntime].map(
  (native) => {
    const { answer, failure, run, ...texts } = FACES[native.id] ?? {};
    return operation({
      id: native.id,
      effect: native.effect,
      effectFor: (args) => getEffectiveNativeEffect(native, args),
      description: native.description,
      ...texts,
      inputSchema: native.inputSchema,
      native,
      run: async (context, args, call) => {
        const raw = withoutXmlFormatting(
          await (run ? run(context, args, call) : context.server.call(
            native.id,
            args,
            call.effect === "read" ? void 0 : call.outcome
          )).catch((error) => {
            throw failure ? failure(error) : error;
          })
        );
        return answer ? answer(raw) : raw;
      }
    });
  }
);
for (const id of Object.keys(FACES))
  if (!nativeOperations.some((item) => item.id === id))
    throw new Error(`Строка таблицы для неизвестной низкоуровневой операции: ${id}`);

// src/query.ts
var IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
function identifier(value, field) {
  const text4 = requiredString(value, field);
  if (!IDENTIFIER.test(text4))
    throw new HcmError(
      "INVALID_IDENTIFIER",
      `${field}: «${text4.slice(0, 64)}» не подходит — нужно имя из латинских букв, цифр и _, первой не цифра.`,
      void 0,
      {
        path: field
      }
    );
  return text4;
}
function looksLikeDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:$|[T ]\d{2}:\d{2})/.test(value);
}
var MIN_INT64 = -(1n << 63n);
var MAX_INT64 = (1n << 63n) - 1n;
function looksLikeInteger(value) {
  if (typeof value !== "string" || !/^(?:0|-?[1-9]\d{0,18})$/.test(value)) return false;
  const parsed = BigInt(value);
  return parsed >= MIN_INT64 && parsed <= MAX_INT64;
}
function looksLikeReal(value) {
  return typeof value === "string" && value.length <= 40 && /^(?:(?:0|-?[1-9]\d*)(?:\.\d+)?|-0\.\d+)$/.test(value);
}
function looksLikeHexId(value) {
  return typeof value === "string" && /^0x[0-9a-fA-F]{1,16}$/.test(value);
}
function literal(value, type) {
  if (type === "integer" && looksLikeInteger(value)) return value;
  if (type === "real" && looksLikeReal(value)) return value;
  if (type === "date" && looksLikeDate(value) && value.length <= 40 && !value.includes("'"))
    return `date('${value}')`;
  if (value === null) return "null()";
  if (typeof value === "boolean") return value ? "true()" : "false()";
  if (typeof value === "number" && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)))
    return decimalLiteral(value);
  if ((type === void 0 || type === "integer") && looksLikeHexId(value)) {
    const id = BigInt(value);
    return id < 1n << 63n ? id.toString(10) : value;
  }
  if (typeof value === "string" && value.length <= 1e4 && !/[\u0000-\u001F]/.test(value))
    return `'${value.replaceAll("'", "''")}'`;
  throw new HcmError(
    "INVALID_FILTER_VALUE",
    "Значение в условии — это строка, число, true, false или null.",
    "ID передаётся строкой: число такой величины теряет последние цифры."
  );
}
function decimalLiteral(value) {
  const source = String(value);
  const scientific = /^(-?)(\d+)(?:\.(\d+))?e([+-]?\d+)$/i.exec(source);
  if (!scientific) return source;
  const [, sign, integral, fractional = "", exponent] = scientific;
  const digits = integral + fractional;
  const point = integral.length + Number(exponent);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}
var OPERATOR_HINT = 'Условие пишется как {поле: {оператор: значение}}, например {fullname: {contains: "Иван"}}; равенство — {поле: значение}.';
function catalogQuery(catalog, where = {}, order, types) {
  const name2 = identifier(catalog, "catalog");
  const conditions = [];
  for (const [field, condition] of Object.entries(inputObject(where, "where"))) {
    const path = `$elem/${identifier(field, "поле условия")}`;
    const type = types?.get(field);
    const nonString = type === "integer" || type === "real" || type === "date" || type === "bool";
    const equals = (value) => value === "" || value === null ? nonString ? `IsEmpty(${path}) = true()` : `(${path} = '' or IsEmpty(${path}) = true())` : `${path} = ${literal(value, type)}`;
    if (condition !== null && typeof condition === "object") {
      const operators = Object.entries(inputObject(condition, "условие"));
      if (operators.length === 0)
        throw new HcmError(
          "INVALID_FILTER_OPERATOR",
          "В условии по полю нет оператора.",
          OPERATOR_HINT,
          { field }
        );
      for (const [operation2, value] of operators) {
        if (operation2 === "eq" || operation2 === "ne" || operation2 === "gt" || operation2 === "gte" || operation2 === "lt" || operation2 === "lte") {
          const operator = { eq: "=", ne: "!=", gt: ">", gte: ">=", lt: "<", lte: "<=" }[operation2];
          if (operation2 === "eq") conditions.push(equals(value));
          else if (operation2 === "ne" && (value === "" || value === null))
            conditions.push(`IsEmpty(${path}) = false()`);
          else conditions.push(`${path} ${operator} ${literal(value, type)}`);
        } else if (operation2 === "contains")
          conditions.push(`contains(${path}, ${literal(value, "string")})`);
        else if (operation2 === "in" && Array.isArray(value) && value.length > 0 && value.length <= 100)
          conditions.push(`(${value.map(equals).join(" or ")})`);
        else
          throw new HcmError(
            "INVALID_FILTER_OPERATOR",
            "Операторы условия: eq, ne, gt, gte, lt, lte, contains, in. Для in нужен массив от 1 до 100 значений.",
            operation2 === "in" ? 'Пример: {role_id: {in: ["admin", "user"]}}.' : /^\$?(starts?_?with|begins?_?with|prefix|ends?_?with|suffix|i?like|regexp?|match(es)?)$/i.test(
              operation2
            ) ? "Условий «начинается с» и шаблонов нет: формы, которая работает на обеих базах данных, сервер не даёт. Подходит contains, а строки по началу значения отбираются после ответа." : OPERATOR_HINT,
            { field, operation: operation2 }
          );
      }
    } else conditions.push(equals(condition));
  }
  const sorted = orderFields(order).map(
    ({ field, descending }) => `$elem/${field}${descending ? " descending" : ""}`
  );
  return `for $elem in ${name2}${conditions.length ? ` where ${conditions.map((condition) => `(${condition})`).join(" and ")}` : ""}${sorted.length ? ` order by ${sorted.join(", ")}` : ""} return $elem`;
}
function orderFields(order) {
  if (order === void 0) return [];
  const items = typeof order === "string" ? [order] : order;
  const wrong = () => {
    throw new HcmError(
      "INVALID_ARGUMENT",
      "order: поле каталога или список до пяти полей; по убыванию — «поле desc»."
    );
  };
  if (!Array.isArray(items) || items.length === 0 || items.length > 5) return wrong();
  return items.map((item) => {
    if (typeof item !== "string") return wrong();
    const [field = "", direction, ...rest] = item.trim().split(/\s+/);
    if (rest.length || direction !== void 0 && !/^(asc|desc)$/i.test(direction))
      return wrong();
    return {
      field: identifier(field, "поле сортировки"),
      descending: direction?.toLowerCase() === "desc"
    };
  });
}
function withoutFalseOffset(value) {
  if (typeof value === "string")
    return /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?\+00:00$/.test(value) ? value.slice(0, -6) : value;
  if (Array.isArray(value)) return value.map(withoutFalseOffset);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [key, withoutFalseOffset(child)])
  );
}
function xqueryNames(query) {
  const names = [];
  for (const [, variable, catalog] of query.matchAll(/\$(\w+)\s+in\s+([A-Za-z_]\w*)/g)) {
    const fields3 = /* @__PURE__ */ new Set();
    for (const [, field] of query.matchAll(new RegExp(`\\$${variable}/([A-Za-z_]\\w*)`, "g")))
      fields3.add(field);
    names.push([catalog, [...fields3]]);
  }
  return names;
}
function cleanXmlValue(value) {
  if (Array.isArray(value)) return value.map(cleanXmlValue);
  if (value === null || typeof value !== "object") return value;
  const entries = Object.entries(value);
  const elements = entries.filter(
    ([key]) => !key.startsWith("@_") && !key.startsWith("#") && !key.startsWith("?")
  );
  if (!elements.length) return value["#text"] ?? "";
  return Object.fromEntries(elements.map(([key, child]) => [key, cleanXmlValue(child)]));
}
function projectFields(data2, fields3) {
  if (fields3 === void 0) return data2;
  if (!Array.isArray(fields3) || fields3.some((field) => typeof field !== "string" || !IDENTIFIER.test(field)))
    throw new HcmError("INVALID_FIELDS", "fields: нужен массив имён полей верхнего уровня.");
  return Object.fromEntries(
    fields3.filter((field) => Object.hasOwn(data2, field)).map((field) => [field, data2[field]])
  );
}
function elementEntries(value) {
  return Object.entries(value).filter(
    ([key]) => !key.startsWith("@_") && !key.startsWith("#") && !key.startsWith("?")
  );
}
function responseChild(response, name2) {
  const matches2 = elementEntries(response).filter(([key]) => localName(key) === name2);
  if (matches2.length > 1 || matches2.length === 1 && Array.isArray(matches2[0][1]))
    throw new HcmError(
      "PLATFORM_RESPONSE",
      `В ответе на запрос XQuery элемент ${name2} повторяется.`
    );
  return matches2[0]?.[1];
}
function responseScalar(value, name2) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const node = value;
    if (elementEntries(node).length === 0 && typeof node["#text"] === "string")
      return node["#text"];
  }
  throw new HcmError("PLATFORM_RESPONSE", `В ответе на запрос XQuery ${name2} — не текст.`);
}
function representationError() {
  throw new HcmError(
    "QUERY_REPRESENTATION",
    "Запрос вернул не строки каталога целиком.",
    "Запрос должен возвращать строки каталога целиком (например `return $e`), а поля выбираются аргументом fields. Запрос, который возвращает отдельные значения или разные элементы, читает native.lds.xQuery."
  );
}
function hasMixedText(value) {
  if (Array.isArray(value)) return value.some(hasMixedText);
  if (!value || typeof value !== "object") return false;
  const node = value;
  const children2 = elementEntries(node);
  return children2.length > 0 && node["#text"] !== void 0 && responseScalar(node["#text"], "содержимое строки").trim() !== "" || children2.some(([, child]) => hasMixedText(child));
}
function objectRows(data2, blankIsEmpty) {
  if (typeof data2 === "string") {
    if (data2 === "" || blankIsEmpty && data2.trim() === "") return [];
    return representationError();
  }
  if (!data2 || typeof data2 !== "object" || Array.isArray(data2)) return representationError();
  const node = data2;
  if (node["#text"] !== void 0 && responseScalar(node["#text"], "содержимое Data").trim() !== "")
    return representationError();
  const entries = elementEntries(node);
  if (entries.length > 1) return representationError();
  if (entries.length === 0) {
    if (!blankIsEmpty && node["#text"] !== void 0 && node["#text"] !== "")
      return representationError();
    return [];
  }
  const children2 = entries[0][1];
  return (Array.isArray(children2) ? children2 : [children2]).map((child) => {
    if (typeof child === "string" && child.trim() === "") return {};
    if (!child || typeof child !== "object" || Array.isArray(child)) return representationError();
    if (hasMixedText(child)) return representationError();
    const row = cleanXmlValue(child);
    if (row === "") return {};
    if (!row || typeof row !== "object" || Array.isArray(row)) return representationError();
    return row;
  });
}
function rowTag(response) {
  const data2 = responseChild(inputObject(response, "ответ на запрос XQuery"), "Data");
  if (!data2 || typeof data2 !== "object" || Array.isArray(data2)) return void 0;
  const entries = elementEntries(data2);
  return entries.length === 1 ? localName(entries[0][0]) : void 0;
}
function queryPage(response, start, limit, fields3, rawQuery) {
  const root = inputObject(response, "ответ на запрос XQuery");
  const data2 = responseChild(root, "Data");
  if (data2 === void 0)
    throw new HcmError("PLATFORM_RESPONSE", "В ответе на запрос XQuery нет Data.");
  const totalNode = responseChild(root, "TotalCount");
  const eofNode = responseChild(root, "EOF");
  const total = totalNode === void 0 ? void 0 : responseScalar(totalNode, "TotalCount");
  if (total !== void 0 && (total.trim().length > 64 || !/^\d+$/.test(total.trim())))
    throw new HcmError(
      "PLATFORM_RESPONSE",
      "В ответе на запрос XQuery TotalCount — не целое неотрицательное число."
    );
  const count = total === void 0 ? void 0 : BigInt(total.trim());
  const serverEOF = eofNode === void 0 ? void 0 : responseScalar(eofNode, "EOF");
  if (serverEOF !== void 0 && !/^(?:0|1|false|true)$/.test(serverEOF.trim()))
    throw new HcmError(
      "PLATFORM_RESPONSE",
      "В ответе на запрос XQuery EOF — не 0, 1, false или true."
    );
  const ended = serverEOF !== void 0 && /^(?:1|true)$/.test(serverEOF.trim());
  const rows = objectRows(data2, !rawQuery || count === 0n || count === void 0 && ended);
  const items = rows.slice(0, limit).map((row) => projectFields(row, fields3));
  const next = start + items.length;
  const inconsistentTotal = count !== void 0 && (rows.length > 0 && BigInt(start + rows.length) > count || ended && BigInt(start + rows.length) < count);
  const hints = [];
  if (inconsistentTotal)
    hints.push(
      "Число строк, которое назвал сервер, не сходится с полученной страницей, поэтому total не показан."
    );
  let more = false;
  let incomplete = false;
  if (items.length === 0) {
    const refused = ended && count === void 0 && start === 0;
    incomplete = refused || !(ended || count !== void 0 && !inconsistentTotal && BigInt(start) >= count);
    if (refused)
      hints.push(
        "Страница пуста, а числа строк сервер не назвал: так он отвечает, когда запрос отвергла база данных, а не когда строк нет. " + (rawQuery ? "Сверить значения с типами полей: дата — через date('…'), ID — без кавычек, строка — в кавычках." : "Сверить значения условий с типами полей каталога.") + " Причину база пишет в лог spxml_unibridge."
      );
    else if (incomplete)
      hints.push(
        "Страница пуста, но сервер не подтвердил, что строки кончились. Следующей позиции нет."
      );
  } else if (items.length === rows.length && (ended || count !== void 0 && !inconsistentTotal && BigInt(next) >= count)) {
  } else if (next > 1e6) {
    incomplete = true;
    hints.push("Следующая позиция больше предела startPosition (1000000): запрос нужно сузить.");
  } else {
    more = true;
  }
  const known = count !== void 0 && !inconsistentTotal && count <= BigInt(Number.MAX_SAFE_INTEGER);
  return {
    items,
    ...known ? { total: Number(count) } : {},
    ...more ? { nextStartPosition: next } : {},
    ...incomplete ? { incomplete: true } : {},
    ...hints.length ? { hint: hints.join(" ") } : {}
  };
}
function hasStructure(data2) {
  return Object.values(data2).some((value) => value !== null && typeof value === "object");
}

// src/operations/batch.ts
var batchEffect = (args, effectOf2) => {
  const steps = args.steps;
  if (!Array.isArray(steps)) return "unknown";
  const effects = steps.map((raw) => {
    const step = inputObject(raw, "step");
    const id = requiredString(step.id, "step.id");
    if (id === "runtime.batch")
      throw new HcmError("NESTED_BATCH", "Пакет внутри пакета не поддерживается.");
    return effectOf2(id)(step.args === void 0 ? {} : inputObject(step.args));
  });
  if (effects.includes("unknown") || effects.includes("write") && effects.includes("execute"))
    return "unknown";
  return effects.includes("execute") ? "execute" : effects.includes("write") ? "write" : "read";
};
var batchFailed = (data2, stored) => {
  if (data2 === null || typeof data2 !== "object" || !("ok" in data2) || data2.ok !== false)
    return void 0;
  const batch = data2;
  const failedSteps = batch.results.flatMap(
    (result, index) => result.ok ? [] : [{ index, id: result.meta.operationId, code: result.error?.code ?? "UNKNOWN" }]
  );
  return {
    code: "BATCH_FAILED",
    message: `Отказало шагов пакета: ${failedSteps.length} из ${batch.requested}${batch.requested > batch.completed ? `; после отказа не запускались: ${batch.requested - batch.completed}` : ""}. До повтора нужно посмотреть исход каждого шага.`,
    hint: stored ? "Номера и коды отказавших шагов — в error.details.failed; ответы шагов сохранены, их читает results.read." : "Номера и коды отказавших шагов — в error.details.failed, ответы шагов — в data.results.",
    retryable: false,
    details: {
      failed: failedSteps.slice(0, 20),
      ...failedSteps.length > 20 ? { failedTotal: failedSteps.length } : {}
    }
  };
};
function stepSummary(step) {
  const { as, ok, data: data2, error } = step;
  return {
    ...as === void 0 ? {} : { as },
    ok,
    ...error?.code ? { code: error.code } : {},
    ...typeof data2?.total === "number" ? { total: data2.total } : {},
    ...Array.isArray(data2?.items) ? { rows: data2.items.length } : {},
    ...data2?.incomplete ? { incomplete: true } : {}
  };
}
var batchOperations = [
  operation({
    id: "runtime.batch",
    effect: "unknown",
    effectFor: batchEffect,
    writesLocalDisk: (args, _inBatch, writes) => {
      if (args === null || typeof args !== "object" || Array.isArray(args)) return false;
      const steps = args.steps;
      return Array.isArray(steps) && steps.some(
        (step) => step !== null && typeof step === "object" && !Array.isArray(step) && typeof step.id === "string" && writes(
          step.id,
          step.args
        )
      );
    },
    reply: { failed: batchFailed, list: { key: "results", summary: stepSummary } },
    description: "Несколько операций одним вызовом: steps — список {id, args, as}. Значение из прошлого шага: {$ref:'имя.data.items.0.id'}, где имя — as того шага, дальше путь по его ответу. Класс вызова — по самому сильному шагу: все шаги читают — чтение, есть запись на сервер — запись (сохранение только на диск — files.read с file, results.export — не требует серверного права write, но в MCP вызывается через hcm_api_write), есть выполнение кода — выполнение. Права проверяются для каждого шага. Это не транзакция: выполненные шаги не откатываются; первый сбой останавливает остальные, если не задано stopOnError:false.",
    inputSchema: schema(
      {
        steps: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "ID операции шага." },
              args: {
                type: "object",
                description: "Аргументы операции; значение из прошлого шага — {$ref:'имя.путь'}."
              },
              as: {
                type: "string",
                description: "Имя шага для ссылок из следующих шагов: латинские буквы, цифры и _, первой не цифра."
              }
            },
            required: ["id"],
            additionalProperties: false
          }
        },
        stopOnError: boolean
      },
      ["steps"]
    ),
    run: async (context, args, call) => {
      if (!Array.isArray(args.steps) || args.steps.length === 0 || args.steps.length > 100)
        throw new HcmError("INVALID_BATCH", "steps: в пакете должно быть от 1 до 100 шагов.");
      const labels = /* @__PURE__ */ new Set();
      for (const [index, raw] of args.steps.entries()) {
        const at = `steps[${index}]`;
        const step = inputObject(raw, at);
        const stepId = requiredString(step.id, `${at}.id`);
        if (stepId === "runtime.batch")
          throw new HcmError("NESTED_BATCH", "Пакет внутри пакета не поддерживается.");
        context.pipeline.describe(stepId);
        if (step.args !== void 0) inputObject(step.args, `${at}.args`);
        if (step.as !== void 0) {
          const label = identifier(step.as, `${at}.as`);
          if (labels.has(label))
            throw new HcmError(
              "DUPLICATE_STEP",
              `${at}.as: имя ${label} уже дано другому шагу; имена шагов пакета не повторяются.`,
              void 0,
              { path: `${at}.as` }
            );
          labels.add(label);
        }
      }
      const named = /* @__PURE__ */ new Map();
      const results = [];
      const recovery = {
        completed: 0,
        requested: args.steps.length,
        sentMutationSteps: 0,
        receipts: []
      };
      call.batchRecovery = recovery;
      const resolveRefs = (value, depth = 0) => {
        if (depth > 32)
          throw new HcmError("REFERENCE_DEPTH", "Аргументы шага вложены глубже 32 уровней.");
        if (Array.isArray(value)) return value.map((item) => resolveRefs(item, depth + 1));
        if (value === null || typeof value !== "object") return value;
        const record2 = inputObject(value);
        if (isStepReference(record2)) {
          const [stepName, ...path] = record2.$ref.split(".");
          let result = named.get(stepName);
          for (const key of path) {
            if (["__proto__", "constructor", "prototype"].includes(key) || result === null || typeof result !== "object" || !Object.hasOwn(result, key))
              throw new HcmError(
                "INVALID_REFERENCE",
                "Ссылка $ref не находит значение: такого шага раньше не было, или в его результате нет такого поля."
              );
            result = result[key];
          }
          if (result === void 0)
            throw new HcmError(
              "INVALID_REFERENCE",
              "Ссылка $ref называет шаг, которого раньше в пакете не было."
            );
          return result;
        }
        return Object.fromEntries(
          Object.entries(record2).map(([key, item]) => [key, resolveRefs(item, depth + 1)])
        );
      };
      for (const raw of args.steps) {
        const step = inputObject(raw, "step");
        const stepId = requiredString(step.id, "step.id");
        let result;
        const childState = { outcome: new WriteOutcome(), effect: "read" };
        try {
          const resolved = step.args === void 0 ? {} : inputObject(resolveRefs(step.args), "step.args");
          result = await context.pipeline.step(stepId, resolved, childState);
        } catch (error) {
          result = context.pipeline.failure(stepId, error);
        }
        const written = childState.outcome.verdict(childState.effect);
        if (written.sent) {
          call.outcome.sending();
          recovery.sentMutationSteps++;
        }
        results.push(
          typeof step.as === "string" ? { as: step.as, ...result } : result
        );
        recovery.completed = results.length;
        const returned = result.data !== null && typeof result.data === "object" ? result.data : void 0;
        recovery.receipts.push({
          index: results.length - 1,
          operationId: stepId,
          ok: result.ok,
          ...result.error === void 0 ? {} : {
            errorCode: result.error.code,
            ...result.error.mutationOutcome === void 0 ? {} : { mutationOutcome: result.error.mutationOutcome }
          },
          ...returned?.mutationOutcome === "confirmed" ? { mutationOutcome: "confirmed" } : {},
          ...written.ids.mutationId === void 0 ? {} : { mutationId: written.ids.mutationId },
          ...written.ids.objectId === void 0 ? {} : { objectId: written.ids.objectId },
          ...written.ids.executionId === void 0 ? {} : { executionId: written.ids.executionId },
          ...written.ids.url === void 0 ? {} : { url: written.ids.url }
        });
        if (step.as !== void 0) named.set(identifier(step.as, "step.as"), result);
        if (!result.ok && args.stopOnError !== false) break;
      }
      return {
        results,
        completed: results.length,
        requested: args.steps.length,
        atomic: false,
        ok: results.every((result) => result.ok)
      };
    }
  })
];

// src/documents.ts
import { createHash } from "node:crypto";
var parser = createPlatformXmlParser({
  preserveOrder: true,
  ignoreAttributes: false,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  commentPropName: "#comment",
  cdataPropName: "#cdata"
});
var builder = createPlatformXmlBuilder({
  preserveOrder: true,
  ignoreAttributes: false,
  format: false,
  commentPropName: "#comment",
  cdataPropName: "#cdata",
  suppressEmptyNode: false
});
var IDENTIFIER2 = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;
var TYPE_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
function name(node) {
  return Object.keys(node).find(
    (key) => !key.startsWith("#") && !key.startsWith("?") && key !== ":@"
  );
}
function local(value) {
  return value.split(":").at(-1);
}
function children(node, key = name(node)) {
  if (key === void 0 || !Array.isArray(node[key])) return [];
  return node[key];
}
function hasExternalData(node, descendants = true) {
  const attributes = node[":@"];
  return !!attributes && typeof attributes === "object" && Object.keys(attributes).some((key) => /^@_EXT-OBJECT-ID$/i.test(key)) || descendants && children(node).some((child) => hasExternalData(child));
}
function assertXmlCharacters2(source) {
  try {
    assertXmlCharacters(source);
  } catch {
    throw new HcmError(
      "INVALID_XML",
      "В значении есть недопустимый символ: XML не принимает управляющие символы и непарные суррогаты."
    );
  }
}
function assertXml(source) {
  try {
    validatePlatformXmlSource(source);
  } catch (error) {
    const message = error instanceof Error ? error.message : "XML документа составлен с ошибкой.";
    throw new HcmError(
      "INVALID_XML",
      message.includes("DOCTYPE") ? "DOCTYPE и объявления ENTITY в XML документа не поддерживаются." : message.startsWith("Неверный XML:") ? "XML документа составлен с ошибкой." : message
    );
  }
}
function compact(nodes, depth = 0) {
  if (depth > 64) throw new HcmError("XML_DEPTH_LIMIT", "Вложенность документа больше 64 уровней.");
  const elements = nodes.filter((node) => name(node) !== void 0);
  if (elements.length === 0)
    return nodes.map(
      (node) => node["#text"] ?? (Array.isArray(node["#cdata"]) ? compact(node["#cdata"], depth + 1) : "")
    ).join("");
  const text4 = nodes.map((node) => String(node["#text"] ?? "")).join("").trim();
  if (text4 !== "" || elements.every((node) => name(node) === "sd")) return text4;
  const result = /* @__PURE__ */ Object.create(null);
  for (const node of elements) {
    const key = name(node);
    const value = compact(children(node), depth + 1);
    if (Object.hasOwn(result, key)) {
      const existing = result[key];
      result[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
    } else result[key] = value;
  }
  return result;
}
function withoutIndentation(nodes) {
  const elements = nodes.some((node) => name(node) !== void 0);
  return nodes.flatMap((node) => {
    const key = name(node);
    if (key !== void 0) return [{ ...node, [key]: withoutIndentation(children(node)) }];
    if (!elements || !Object.hasOwn(node, "#text")) return [node];
    const text4 = String(node["#text"]).replace(/^\s*\n\s*/, "").replace(/\s*\n\s*$/, "");
    return text4 ? [{ ...node, "#text": text4 }] : [];
  });
}
function semantic(nodes) {
  const structural = nodes.some((node) => name(node) !== void 0) && nodes.every((node) => !Object.hasOwn(node, "#text") || /^\s*$/.test(String(node["#text"])));
  return nodes.filter(
    (node) => !(structural && Object.hasOwn(node, "#text") && /^\s*$/.test(String(node["#text"])))
  ).map((node) => {
    const out = /* @__PURE__ */ Object.create(null);
    for (const [key, value] of Object.entries(node))
      out[key] = Array.isArray(value) ? semantic(value) : value;
    return out;
  });
}
function preserveComments(existing, next) {
  const hasComment = existing.some((node) => Object.hasOwn(node, "#comment"));
  if (!hasComment) return next;
  let splitIndex = existing.findIndex(
    (node) => Object.hasOwn(node, "#text") && String(node["#text"]).trim() !== "" || Object.hasOwn(node, "#cdata") || name(node) !== void 0
  );
  if (splitIndex < 0) splitIndex = existing.length;
  const before = existing.slice(0, splitIndex).filter((node) => Object.hasOwn(node, "#comment"));
  const after = existing.slice(splitIndex).filter((node) => Object.hasOwn(node, "#comment"));
  return [...before, ...next, ...after];
}
function encodeValue(key, value, depth = 0) {
  if (!IDENTIFIER2.test(key) || depth > 64)
    throw new HcmError(
      "INVALID_FIELD",
      "Недопустимое имя поля или вложенность больше 64 уровней.",
      void 0,
      {
        path: key
      }
    );
  if (value === null) return { [key]: [] };
  if (typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
    if (typeof value === "number" && (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value)))
      throw new HcmError(
        "INVALID_FIELD_VALUE",
        "Число нельзя записать точно: оно не конечное или слишком большое. Большое целое передаётся строкой.",
        void 0,
        { path: key }
      );
    const text4 = String(value);
    assertXmlCharacters2(text4);
    return { [key]: [{ "#text": text4 }] };
  }
  if (value === void 0 || Array.isArray(value))
    throw new HcmError(
      "INVALID_FIELD_VALUE",
      "Значение поля не задано или это массив в массиве. Вложенные поля задаёт объект, повторяющееся поле — массив значений.",
      void 0,
      { path: key }
    );
  const data2 = inputObject(value, key);
  const nested = [];
  for (const [childKey, childValue] of Object.entries(data2)) {
    if (Array.isArray(childValue))
      for (const item of childValue) nested.push(encodeValue(childKey, item, depth + 1));
    else nested.push(encodeValue(childKey, childValue, depth + 1));
  }
  return { [key]: nested };
}
var ID_TEXT = /^(?:0x[0-9a-f]{1,16}|[1-9]\d{0,19})$/i;
function sameKey(stored, key, type) {
  const text4 = String(stored);
  return text4 === key || (type === void 0 || type === "integer") && ID_TEXT.test(text4) && ID_TEXT.test(key) && BigInt(text4) === BigInt(key);
}
function normalizeXmlLineEndings(value) {
  return value.replace(/\r\n?/g, "\n");
}
function sameData(left, right, eol) {
  if (left === right) return true;
  if (typeof left === "string" && typeof right === "string") {
    if (!eol) return false;
    const type = eol.path ? eol.fieldTypes?.get(eol.path) : void 0;
    if (type !== void 0 && type !== "" && type !== "string") return false;
    return normalizeXmlLineEndings(left) === normalizeXmlLineEndings(right);
  }
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  if (Array.isArray(left) || Array.isArray(right))
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => sameData(item, right[index], eol));
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return leftKeys.length === rightKeys.length && leftKeys.every(
    (key) => Object.hasOwn(right, key) && sameData(
      left[key],
      right[key],
      eol ? {
        ...eol.fieldTypes ? { fieldTypes: eol.fieldTypes } : {},
        path: eol.path ? `${eol.path}.${key}` : key
      } : void 0
    )
  );
}
function sameValue(stored, value, replacement, type, fieldTypes2, fieldPath) {
  if (typeof value === "boolean") return stored === String(value) || stored === (value ? "1" : "0");
  if (typeof value === "string" || typeof value === "number") {
    if (typeof stored !== "string") return false;
    const target2 = String(withoutFalseOffset(String(value)));
    if (typeof value === "string" && (type === void 0 || type === "" || type === "string"))
      return normalizeXmlLineEndings(stored) === normalizeXmlLineEndings(target2) || sameKey(stored, target2, type);
    return sameKey(stored, target2, type);
  }
  const encoded = replacement.length === 1 ? withoutFalseOffset(compact(children(replacement[0]))) : replacement.map((node) => withoutFalseOffset(compact(children(node))));
  return sameData(encoded, stored, {
    ...fieldTypes2 ? { fieldTypes: fieldTypes2 } : {},
    ...fieldPath ? { path: fieldPath } : {}
  });
}
var isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var unwrapSingle = (v, other) => Array.isArray(v) && v.length === 1 && !Array.isArray(other) ? v[0] : v;
function sameBrief(left, right) {
  const l = unwrapSingle(left, right);
  const r = unwrapSingle(right, left);
  if (l === r) return true;
  if (typeof l === "string" && (typeof r === "boolean" || typeof r === "number"))
    return typeof r === "boolean" ? l === String(r) || l === (r ? "1" : "0") : l === String(r);
  if (typeof r === "string" && (typeof l === "boolean" || typeof l === "number"))
    return sameBrief(r, l);
  if (Array.isArray(l) && Array.isArray(r))
    return l.length === r.length && l.every((item, i) => sameBrief(item, r[i]));
  if (isPlain(l) && isPlain(r)) {
    const keys = Object.keys(l);
    return keys.length === Object.keys(r).length && keys.every((k) => Object.hasOwn(r, k) && sameBrief(l[k], r[k]));
  }
  return false;
}
function brief(value, nested = false) {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return `[${value.length} items]`;
  const entries = Object.entries(value);
  if (!nested) return Object.fromEntries(entries.map(([key, item]) => [key, brief(item, true)]));
  const keys = entries.map(
    ([key, item]) => Array.isArray(item) ? `${key}: ${item.length} items` : key
  );
  return `{${keys.slice(0, 4).join(", ")}${keys.length > 4 ? ", …" : ""}}`;
}
function briefDiff(before, after, depth = 0) {
  if (depth >= 4) return [brief(before, true), brief(after, true)];
  const b = unwrapSingle(before, after);
  const a = unwrapSingle(after, before);
  const diffEntries = (rows, limit, nestedMissing, init) => {
    const bPairs = init ? [...init[0]] : [];
    const aPairs = init ? [...init[1]] : [];
    let shown2 = 0;
    let omitted = 0;
    for (const [label, inB, bv, inA, av] of rows) {
      if (inB && inA && sameBrief(bv, av)) continue;
      if (shown2 >= limit) {
        omitted++;
        continue;
      }
      shown2++;
      if (inB && inA) {
        const [bd, ad] = briefDiff(bv, av, depth + 1);
        bPairs.push([label, bd]);
        aPairs.push([label, ad]);
      } else if (inB) bPairs.push([label, brief(bv, nestedMissing)]);
      else aPairs.push([label, brief(av, nestedMissing)]);
    }
    if (shown2 === 0 && bPairs.length === 0) return void 0;
    if (omitted > 0) {
      bPairs.push(["…", `+${omitted}`]);
      aPairs.push(["…", `+${omitted}`]);
    }
    return [Object.fromEntries(bPairs), Object.fromEntries(aPairs)];
  };
  if (isPlain(b) && isPlain(a)) {
    const rows = [.../* @__PURE__ */ new Set([...Object.keys(b), ...Object.keys(a)])].map(
      (k) => [k, Object.hasOwn(b, k), b[k], Object.hasOwn(a, k), a[k]]
    );
    return diffEntries(rows, 10, depth > 0) ?? [brief(b, depth > 0), brief(a, depth > 0)];
  }
  if (Array.isArray(b) || Array.isArray(a)) {
    const bArr = Array.isArray(b) ? b : b === "" ? [] : [b];
    const aArr = Array.isArray(a) ? a : a === "" ? [] : [a];
    if (bArr.length === 1 && aArr.length === 1) {
      const [b0, a0] = briefDiff(bArr[0], aArr[0], depth + 1);
      return [[b0], [a0]];
    }
    const init = bArr.length === aArr.length ? void 0 : [[["length", bArr.length]], [["length", aArr.length]]];
    const rows = Array.from(
      { length: Math.max(bArr.length, aArr.length) },
      (_, i) => [`[${i}]`, i < bArr.length, bArr[i], i < aArr.length, aArr[i]]
    );
    return diffEntries(rows, 5, false, init) ?? [brief(b, depth > 0), brief(a, depth > 0)];
  }
  return [brief(b, depth > 0), brief(a, depth > 0)];
}
function patchSegments(path) {
  const parts = path.match(/[^.[\]]+(?:\[[^\]]*\])?/g) ?? [];
  const matches2 = parts.map(
    (part) => /^([A-Za-z_][A-Za-z0-9_:-]*)(?:\[(?:(\d+)|([A-Za-z_][A-Za-z0-9_:-]*)=([^\]]*))\])?$/.exec(part)
  );
  if (parts.join(".") !== path || matches2.some((match) => match === null))
    throw new HcmError(
      "INVALID_PATCH_PATH",
      "Путь к полю записан неверно.",
      "Примеры пути: field, elem[0].field, list.item[code=abc].name (ключ и значение без внешних кавычек).",
      { path }
    );
  return matches2;
}
var XmlDocument = class _XmlDocument {
  constructor(root) {
    this.root = root;
  }
  static parse(source) {
    assertXml(source);
    let nodes;
    try {
      nodes = parseValidatedXml(parser, source);
    } catch {
      throw new HcmError(
        "INVALID_XML",
        "Не удалось разобрать XML документа: превышены ограничения разбора."
      );
    }
    let roots = nodes.filter((node) => name(node) !== void 0);
    if (roots.length === 1 && local(name(roots[0])) === "Envelope") {
      const body = children(roots[0]).find((node) => local(name(node) ?? "") === "Body");
      const response = body && children(body).find((node) => /(?:LoadDoc|GetDoc)Response$/.test(local(name(node) ?? "")));
      const data2 = response && children(response).find((node) => local(name(node) ?? "") === "Data");
      if (!data2) throw new HcmError("DOCUMENT_RESPONSE", "В ответе сервера нет данных документа.");
      roots = children(data2).filter((node) => name(node) !== void 0);
    }
    if (roots.length !== 1 || local(name(roots[0])) === "Envelope")
      throw new HcmError("DOCUMENT_RESPONSE", "В ответе сервера не один документ XML.");
    return new _XmlDocument(roots[0]);
  }
  static create(type, data2, formUrl) {
    if (!TYPE_IDENTIFIER.test(type))
      throw new HcmError("INVALID_TYPE", "Недопустимое имя типа объекта.");
    const root = encodeValue(type, data2);
    if (formUrl !== void 0) {
      const url = requiredString(formUrl, "formUrl");
      assertXmlCharacters2(url);
      root[":@"] = { "@_SPXML-FORM": url };
    }
    return new _XmlDocument(root);
  }
  /** Тип и адрес формы — без сборки XML, которую делает snapshot. */
  form() {
    const formUrl = this.root[":@"]?.["@_SPXML-FORM"];
    return { type: local(name(this.root)), ...typeof formUrl === "string" ? { formUrl } : {} };
  }
  snapshot() {
    const xml = builder.build(withoutIndentation([this.root]));
    assertXml(xml);
    const data2 = inputObject(compact(children(this.root)), "содержимое документа");
    return {
      ...this.form(),
      xml,
      data: data2,
      fingerprint: createHash("sha256").update(JSON.stringify(semantic([this.root]))).digest("hex")
    };
  }
  /** types — TYPE полей формы по пути, как DataShape.types; без него ID узнаётся по виду. */
  patch(input, types) {
    const before = this.snapshot();
    const workingRoot = structuredClone(this.root);
    const operations2 = Array.isArray(input) ? input : Object.entries(inputObject(input, "patch")).map(([path, value]) => ({
      op: "set",
      path,
      value
    }));
    if (operations2.length > 1e3)
      throw new HcmError("PATCH_LIMIT", "В одном patch не больше 1000 изменений.");
    const changes = [];
    const written = [];
    for (const raw of operations2) {
      const operation2 = inputObject(raw, "элемент patch");
      const path = requiredString(operation2.path, "path");
      const segments = patchSegments(path);
      const upTo = (count) => segments.slice(0, count).map((part) => part[0]).join(".");
      const typeOf = (count, child) => types?.get(
        [
          ...segments.slice(0, count).map((part) => part[1]),
          ...child === void 0 ? [] : [child]
        ].join(".")
      );
      let createdKeyedElement = false;
      let created = false;
      if (operation2.op !== "set" && operation2.op !== "remove")
        throw new HcmError("INVALID_PATCH", "op: поддерживаются set и remove.");
      const absent = () => new HcmError(
        "PATCH_PATH_MISSING",
        `remove: в документе нет ${path}.`,
        "Ничего не записано. Что есть в документе, показывает objects.get.",
        { path }
      );
      let parent = children(workingRoot);
      for (let index = 0; index < segments.length; index++) {
        const match = segments[index];
        const field = match[1];
        const position = match[2] === void 0 ? void 0 : Number(match[2]);
        const key = match[3];
        const keyValue = match[4];
        if (index === 0 && local(field) === "id")
          throw new HcmError("IMMUTABLE_ID", "ID объекта изменить нельзя.");
        const matches2 = parent.map((node, i) => ({ node, i })).filter(
          (item) => name(item.node) === field && (key === void 0 || children(item.node).some(
            (child) => name(child) === key && sameKey(compact(children(child)), keyValue, typeOf(index + 1, key))
          ))
        );
        if (position === void 0 && matches2.length > 1)
          throw new HcmError(
            "AMBIGUOUS_PATCH",
            "Таких полей несколько: нужно указать номер элемента, например [0], или ключ [имя=значение], который есть только у одного.",
            operation2.op === "remove" && key === void 0 && index > 0 && index === segments.length - 1 ? `Чтобы убрать все элементы, нужно удалить сам список: remove ["${upTo(index)}"].` : void 0,
            { path }
          );
        let chosen = matches2[position ?? 0];
        if (chosen && hasExternalData(chosen.node, index === segments.length - 1))
          throw new HcmError(
            "EXTERNAL_FIELD_REQUIRES_API",
            "Поле хранится отдельно от документа как большое поле.",
            "Клиент большие поля не меняет; обычное изменение документа сведения о таком поле не переписывает.",
            { path }
          );
        if (index < segments.length - 1) {
          if (!chosen && operation2.op === "remove") throw absent();
          if (!chosen && position === void 0 && (createdKeyedElement || segments.slice(index).some((part) => part[3] !== void 0))) {
            const node = encodeValue(field, key === void 0 ? {} : { [key]: keyValue });
            chosen = { node, i: parent.length };
            parent.push(node);
            created = true;
            createdKeyedElement ||= key !== void 0;
          }
          if (!chosen)
            throw new HcmError(
              "PATCH_PATH_MISSING",
              "В документе нет родительского поля.",
              `В документе нет ${upTo(index + 1)}: пустую структуру сервер не хранит. Нужно записать её целиком — {"${upTo(index + 1)}": {…}}; путь с ключом элемента списка, [ключ=значение], создаёт её сам.`,
              {
                path
              }
            );
          parent = children(chosen.node);
          continue;
        }
        const stored = chosen && !created ? withoutFalseOffset(compact(children(chosen.node))) : void 0;
        if (operation2.op === "remove") {
          if (!chosen) throw absent();
          parent.splice(chosen.i, 1);
        } else {
          if (!Object.hasOwn(operation2, "value"))
            throw new HcmError("INVALID_PATCH", "Для set нужно value.", void 0, { path });
          if (key !== void 0) inputObject(operation2.value, "значение элемента с ключом");
          const made = segments[index - 1];
          if (created && made?.[3] === field && !sameKey(operation2.value, made[4], typeOf(index + 1)))
            throw new HcmError(
              "INVALID_PATCH",
              "Ключ в значении не совпадает с ключом в пути.",
              "Элемент создан с ключом из пути: в значение нужно записать его же.",
              { path }
            );
          const replacement = Array.isArray(operation2.value) ? operation2.value.map((value) => encodeValue(field, value)) : [encodeValue(field, operation2.value)];
          if (key !== void 0 && !sameKey(
            inputObject(compact(children(replacement[0])), "значение элемента с ключом")[key],
            keyValue,
            typeOf(index + 1, key)
          ))
            throw new HcmError(
              "INVALID_PATCH",
              "Ключ в значении не совпадает с ключом в пути.",
              void 0,
              {
                path
              }
            );
          if (stored !== void 0 && sameValue(
            stored,
            operation2.value,
            replacement,
            typeOf(index + 1),
            types,
            segments.slice(0, index + 1).map((part) => part[1]).join(".")
          ))
            continue;
          if (chosen) {
            if (replacement.length === 1) {
              if (chosen.node[":@"] !== void 0) replacement[0][":@"] = chosen.node[":@"];
              const nextChildren = preserveComments(
                children(chosen.node),
                children(replacement[0])
              );
              if (nextChildren !== children(replacement[0])) replacement[0][field] = nextChildren;
            }
            parent.splice(chosen.i, 1, ...replacement);
          } else {
            if (position !== void 0)
              throw new HcmError(
                "PATCH_INDEX_MISSING",
                "Элемента с таким номером нет.",
                void 0,
                {
                  path
                }
              );
            parent.push(...replacement);
          }
        }
        const diff = stored !== void 0 && operation2.op === "set" ? briefDiff(stored, operation2.value) : void 0;
        changes.push({
          op: operation2.op,
          path,
          ...diff ? { before: diff[0], after: diff[1] } : {
            ...stored === void 0 ? {} : { before: brief(stored) },
            ...operation2.op === "set" ? { after: brief(operation2.value) } : {}
          }
        });
        if (operation2.op === "set") written.push({ path, value: operation2.value });
      }
    }
    const after = new _XmlDocument(workingRoot).snapshot();
    this.root = workingRoot;
    return { before, after, changes, written };
  }
};

// src/protocol/library-functions.ts
function normalizeFormParams(source, library = false) {
  return source.replace(
    /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(?:[^<>"']|"[^"]*"|'[^']*')+>/g,
    (tag) => {
      if (/^<[!?\/]/.test(tag)) return tag;
      const counts = /* @__PURE__ */ new Map();
      return tag.replace(/\s+([^\s=/>]+)\s*=\s*(?:"[^"]*"|'[^']*')/g, (attribute, name2) => {
        const key = name2.toUpperCase();
        const count = counts.get(key) ?? 0;
        counts.set(key, count + 1);
        if (key === "PARAM") return attribute.replace(name2, `PARAM__${count}`);
        if (library && count) attribute = attribute.replace(name2, `${name2}__${count}`);
        return key === "EXPR" ? attribute.replace(/&(?!(?:amp|lt|gt|apos|quot|#\d+|#x[\da-fA-F]+);)/g, "&amp;") : attribute;
      });
    }
  );
}
function decodeLibrary(bytes) {
  const [first, second, third] = bytes;
  const encoding = first === 239 && second === 187 && third === 191 ? "utf-8" : first === 255 && second === 254 ? "utf-16le" : first === 254 && second === 255 ? "utf-16be" : /^\s*<\?xml\s[^>]*?\bencoding\s*=\s*["']([^"']+)["']/.exec(
    bytes.subarray(0, 256).toString("latin1")
  )?.[1] ?? "utf-8";
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}
var LibraryReader = class _LibraryReader {
  constructor(applicationInfo, readFile, ttlMs = _LibraryReader.TTL_MS, now = Date.now) {
    this.applicationInfo = applicationInfo;
    this.readFile = readFile;
    this.ttlMs = ttlMs;
    this.now = now;
  }
  static TTL_MS = 6e4;
  /** Общие документы сервера: библиотеки, которые клиент читает, и ID остальных. */
  shared;
  files = /* @__PURE__ */ new Map();
  /** Сбросить кэш общих документов и прочитанных файлов библиотек. */
  invalidate() {
    this.shared = void 0;
    this.files.clear();
  }
  file({ url }, fresh = false) {
    const cached = !fresh ? this.files.get(url) : void 0;
    if (cached && cached.expires > this.now()) return cached.value;
    const reading = this.readFile(url).then((response) => {
      const encoded = findXmlNode(response, "Data");
      if (typeof encoded !== "string") throw new Error();
      const source = decodeLibrary(Buffer.from(encoded, "base64"));
      const root = findXmlNode(parseXml(normalizeFormParams(source, true)), "SPXML-INLINE-FORM");
      if (root === void 0) return [];
      if (!root || typeof root !== "object" || Array.isArray(root)) throw new Error();
      return Object.values(root).flatMap((library) => {
        if (!library || typeof library !== "object" || Array.isArray(library)) return [];
        return Object.entries(library).flatMap(([method, value]) => {
          const attributes = value;
          const gate = attributes?.["@_ALLOW-CALL-FROM-CLIENT"];
          const serverOnly = gate !== "1" && attributes?.["@_PROPERTY"] === "1" && attributes["@_EXPR"] !== void 0;
          if (gate === void 0 && !serverOnly) return [];
          return [
            {
              id: method,
              parameters: Object.entries(attributes).filter(([key]) => /^@_PARAM__\d+$/.test(key)).map(([, value2]) => String(value2)),
              allowed: gate === "1",
              ...serverOnly ? { serverOnly: true } : {},
              code: String(attributes?.["@_EXPR"] ?? "")
            }
          ];
        });
      });
    }).catch(() => {
      if (this.files.get(url)?.value === reading) this.files.delete(url);
      return void 0;
    });
    this.files.set(url, { expires: this.now() + this.ttlMs, value: reading });
    return reading;
  }
  /**
   * Функции библиотек. skipped — библиотеки, файл которых не прочитан; excluded — общие документы
   * с этим ID, которые клиент как библиотеки не читает: они лежат в базе данных.
   */
  async read(library, options) {
    const fresh = options?.fresh === true;
    if (fresh || !this.shared || this.shared.expires <= this.now()) {
      const reading = this.applicationInfo(fresh).then((info) => {
        if (!Array.isArray(info.shared_docs)) throw new Error();
        const files2 = [];
        const excluded = /* @__PURE__ */ new Set();
        for (const file of info.shared_docs) {
          if (!file || typeof file.id !== "string" || typeof file.url !== "string") continue;
          let read = true;
          try {
            const url = new URL(file.url);
            read = url.hostname.toLowerCase() !== String(info.default_db_name).toLowerCase() && !(url.protocol === "x-local:" && url.hostname === "data_local");
          } catch {
          }
          if (read) files2.push(file);
          else excluded.add(file.id);
        }
        return { files: files2, excluded };
      }).catch(() => {
        if (this.shared?.value === reading) this.shared = void 0;
        return void 0;
      });
      this.shared = { expires: this.now() + this.ttlMs, value: reading };
    }
    const shared = await this.shared.value;
    if (!shared) return void 0;
    const wanted = (id) => library === void 0 || id === library;
    const files = shared.files.filter((file) => wanted(file.id));
    const targets = /* @__PURE__ */ new Map();
    const skipped = /* @__PURE__ */ new Set();
    for (const file of files) {
      const result = await this.file(file, fresh);
      if (result === void 0) skipped.add(file.id);
      else
        for (const fn of result) {
          const id = `${file.id}.${fn.id}`;
          targets.set(id, { ...fn, id });
        }
    }
    return {
      targets: [...targets.values()].sort((a, b) => a.id.localeCompare(b.id)),
      skipped: [...skipped],
      excluded: [...shared.excluded].filter(wanted)
    };
  }
};

// src/schema-form.ts
function withRepeated(value, repeated, prefix = "") {
  if (Array.isArray(value)) return value.map((item) => withRepeated(item, repeated, prefix));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      const path = prefix ? `${prefix}.${key}` : key;
      const shaped = withRepeated(child, repeated, path);
      return [key, repeated.has(path) && !Array.isArray(shaped) ? [shaped] : shaped];
    })
  );
}
var PRIMITIVE_FORM_TYPES = /^(string|integer|real|bool|date|binary|variant|record|attr)$/;
var parser2 = createPlatformXmlParser({
  preserveOrder: true,
  ignoreAttributes: false,
  parseTagValue: false,
  parseAttributeValue: false
});
var text = (value) => typeof value === "string" ? value : "";
var attrsObject = (node) => {
  const raw = node[":@"];
  return raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
};
var nodeName = (node) => Object.keys(node).find((key) => !/^[#?:]/.test(key)) ?? "";
var nodeChildren = (node) => {
  const value = node[nodeName(node)];
  return Array.isArray(value) ? value : [];
};
var nodeAttr = (node, key) => text(attrsObject(node)[`@_${key}`]);
var findNode = (nodes, target2) => {
  for (const node of nodes) {
    if (nodeName(node) === target2) return node;
    const found = findNode(nodeChildren(node), target2);
    if (found) return found;
  }
  return void 0;
};
function parseForm(source) {
  const normalized = normalizeFormParams(source);
  try {
    validatePlatformXmlSource(normalized);
    const root = findNode(parseValidatedXml(parser2, normalized), "SPXML-FORM");
    if (root) return nodeChildren(root).filter((node) => nodeName(node));
  } catch {
    throw new HcmError("FORM_RESPONSE", "Сервер вернул форму с ошибкой в XML.");
  }
  throw new HcmError("FORM_RESPONSE", "В ответе сервера нет формы (SPXML-FORM).");
}
function* formIncludeUrls(nodes, baseUrl) {
  for (const node of nodes) {
    if (["USE", "INCLUDE"].includes(nodeName(node)) && nodeAttr(node, "FORM")) {
      const target2 = nodeAttr(node, "FORM");
      yield target2.startsWith("//") ? `x-local:${target2}` : new URL(target2, baseUrl).href;
    }
  }
}
function registerFormSamples(nodes, samples) {
  for (const node of nodes)
    if (!/^(USE|INCLUDE|On|DocDesc)/.test(nodeName(node))) samples.set(nodeName(node), node);
}
function extractRowType(nodes, catalogId) {
  const root = nodes.find((node) => nodeName(node) === catalogId);
  const row = root && nodeChildren(root).find((node) => nodeAttr(node, "MULTIPLE") === "1");
  return row ? nodeName(row) : "";
}
function findFormRoot(roots, requestedType) {
  const candidates = roots.filter(
    (node) => nodeAttr(node, "SAMPLE") !== "1" && !/^(USE|INCLUDE|On|DocDesc)/.test(nodeName(node))
  );
  if (requestedType === void 0) return candidates.length === 1 ? candidates[0] : void 0;
  return candidates.find((node) => nodeName(node) === requestedType);
}
function walkFormTree(rootNodes, options) {
  const resolveBase = (base, stack, inherit) => {
    if (stack.includes(base)) {
      options.onCycle?.(base);
      return void 0;
    }
    const sample = options.samples.get(base);
    if (!sample && (inherit || base && !PRIMITIVE_FORM_TYPES.test(base)))
      options.onMissingBase?.(base, inherit);
    return sample;
  };
  const nextOrigin = (origin, base) => origin === "own" ? `inherited:${base}` : origin;
  const step = (nodes, prefix, origin, stack, depth) => {
    if (options.maxDepth !== void 0 && depth > options.maxDepth || options.maxStack !== void 0 && stack.length > options.maxStack) {
      options.onLimit?.();
      return;
    }
    for (const node of nodes) {
      const key = nodeName(node);
      const base = nodeAttr(node, "TYPE");
      if (key === "INHERIT") {
        const sample2 = resolveBase(base, stack, true);
        if (sample2)
          step(nodeChildren(sample2), prefix, nextOrigin(origin, base), [...stack, base], depth + 1);
        continue;
      }
      if (options.skip(node, key)) continue;
      const path = prefix ? `${prefix}.${key}` : key;
      const result = options.visit({
        node,
        key,
        path,
        prefix,
        base,
        origin,
        resolveBase: () => resolveBase(base, stack, false)
      });
      if (result === false) continue;
      const sample = result === void 0 ? resolveBase(base, stack, false) : result;
      if (sample)
        step(nodeChildren(sample), path, nextOrigin(origin, base), [...stack, base], depth + 1);
      step(nodeChildren(node), path, origin, stack, depth + 1);
    }
  };
  step(rootNodes, "", "own", [], 0);
}
function extractDocumentForm(allRoots, samples) {
  const roots = allRoots.filter(
    (node) => !/^(USE|INCLUDE|On|METHOD|PROPERTY|SCRIPT)/.test(nodeName(node))
  );
  const fields3 = [];
  for (const root of roots) {
    walkFormTree(nodeChildren(root), {
      samples,
      maxDepth: 32,
      skip: (_, key) => !key || key === "OnBeforeSave" || key === "OnCreate",
      visit: ({ node, path, base }) => {
        const defaultValue = nodeAttr(node, "DEFAULT");
        fields3.push({
          path,
          type: base || "element",
          multiple: nodeAttr(node, "MULTIPLE") === "1",
          ...defaultValue ? { default: defaultValue } : {}
        });
      }
    });
  }
  return { roots: roots.map(nodeName), fields: fields3 };
}
function extractCatalogFields(catalogRoots, catalogId, type, samples) {
  const query = /* @__PURE__ */ new Map();
  const roots = catalogRoots.filter((node) => nodeAttr(node, "SAMPLE") !== "1");
  const own = roots.find((node) => nodeName(node) === catalogId);
  const record2 = findNode(roots, type) ?? (own ? nodeChildren(own).find((node) => nodeAttr(node, "MULTIPLE") === "1") : void 0);
  if (record2) {
    walkFormTree(nodeChildren(record2), {
      samples,
      skip: (_, key) => !key || /^(On|DocDesc)/.test(key),
      visit: ({ node, path }) => {
        query.set(path, node);
      }
    });
  }
  return query;
}
function extractDocumentShape(roots, type, samples) {
  const root = roots.find((node) => nodeName(node) === type && nodeAttr(node, "SAMPLE") !== "1");
  const parents = /* @__PURE__ */ new Set();
  const computed = /* @__PURE__ */ new Set();
  const stored = /* @__PURE__ */ new Set();
  const serverFilled = /* @__PURE__ */ new Set();
  const shape = {
    fields: /* @__PURE__ */ new Set(),
    repeated: /* @__PURE__ */ new Set(),
    types: /* @__PURE__ */ new Map(),
    parents,
    computed,
    serverFilled
  };
  if (root) {
    walkFormTree(nodeChildren(root), {
      samples,
      maxStack: 64,
      onLimit: () => {
        shape.partial = true;
      },
      onMissingBase: () => {
        shape.partial = true;
      },
      skip: (_, key) => !key || /^(On|DocDesc)/.test(key),
      visit: ({ node, key, path, prefix, base }) => {
        const isComputed = nodeAttr(node, "PROPERTY") === "1";
        if (!prefix) shape.fields.add(key);
        if (prefix && !isComputed) parents.add(prefix);
        (isComputed ? computed : stored).add(path);
        shape.types.set(path, base);
        if (nodeAttr(node, "MULTIPLE") === "1") shape.repeated.add(path);
      }
    });
  }
  for (const path of stored) computed.delete(path);
  const onSave = roots.find((node) => nodeName(node) === "OnBeforeSave");
  const code = onSave ? nodeAttr(onSave, "EXPR") : "";
  for (const path of stored)
    if (!path.includes(".") && code.includes(`TopElem.${path}.Clear()`) && new RegExp(String.raw`TopElem\.${path}\s*=(?!=)`).test(code))
      serverFilled.add(path);
  return shape;
}
function extractFormFields(root, samples, query, resolveTitle, notes) {
  const fields3 = /* @__PURE__ */ new Map();
  const methods = /* @__PURE__ */ new Map();
  walkFormTree(nodeChildren(root), {
    samples,
    maxStack: 64,
    onLimit: () => {
      throw new HcmError("FORM_DEPTH_LIMIT", "Наследование в форме глубже 64 уровней.");
    },
    onCycle: () => {
      throw new HcmError(
        "FORM_INHERITANCE",
        "Базовые типы формы ссылаются друг на друга по кругу."
      );
    },
    onMissingBase: (base) => {
      const note = `Базовый тип ${base} не найден: его поля в ответ не попали.`;
      if (!notes.includes(note)) notes.push(note);
    },
    skip: (node, key) => !key || /^(On|DocDesc)$|^On/.test(key) || nodeAttr(node, "TEMP") === "1",
    visit: ({ node, path, base, origin, resolveBase }) => {
      const catalogNode = query.get(path);
      const parameters = Object.entries(attrsObject(node)).filter(([key]) => /^@_PARAM__\d+$/.test(key)).map(([, value]) => text(value));
      const computed = nodeAttr(node, "PROPERTY") === "1";
      if (computed && (parameters.length || !nodeAttr(node, "TITLE") && !catalogNode)) {
        methods.set(path, { name: path, parameters });
        return false;
      }
      const title = resolveTitle(
        nodeAttr(node, "TITLE") || (catalogNode ? nodeAttr(catalogNode, "TITLE") : "")
      );
      const sample = resolveBase();
      const field = {
        path,
        type: (sample ? "" : base) || (!nodeChildren(node).some((child) => nodeName(child)) && catalogNode ? nodeAttr(catalogNode, "TYPE") : "") || "element",
        origin
      };
      if (title) field.title = title;
      if (nodeAttr(node, "FOREIGN-ARRAY")) field.references = nodeAttr(node, "FOREIGN-ARRAY");
      if (nodeAttr(node, "MULTIPLE") === "1") field.multiple = true;
      if (nodeAttr(node, "NOT-NULL") === "1") field.required = true;
      if (nodeAttr(node, "PRIMARY-KEY")) field.key = nodeAttr(node, "PRIMARY-KEY");
      if (computed) field.computed = true;
      if (catalogNode) field.query = true;
      fields3.set(path, field);
      return sample ?? null;
    }
  });
  return { fields: fields3, methods };
}

// src/schema.ts
var list = (value) => (Array.isArray(value) ? value : [value]).filter((v) => !!v && typeof v === "object");
var data = (value) => list(value)[0] ?? {};
function serverDatabases(info) {
  return list(info.databases).flatMap(
    (db) => typeof db.id === "string" ? [{ id: db.id, catalogs: list(db.catalogs) }] : []
  );
}
var TITLE_CALL = /^(i18n\.t|ms_tools\.get_const)\s*\(\s*(['"])([^'"\\]*)\2\s*\)$/;
function parseTitleCall(value) {
  const trimmed = value.trim();
  const inner = /^##([\s\S]*)##$/.exec(trimmed)?.[1]?.trim() ?? trimmed;
  const match = TITLE_CALL.exec(inner);
  return match ? [match[1], match[3]] : void 0;
}
function resolveTitleCall(value, dictionary, translations) {
  const call = parseTitleCall(value);
  return call ? (call[0] === "i18n.t" ? translations : dictionary)?.get(call[1]) ?? "" : void 0;
}
function hasI18nNodeTitle(nodes) {
  return nodes.some(
    (node) => parseTitleCall(nodeAttr(node, "TITLE"))?.[0] === "i18n.t" || hasI18nNodeTitle(nodeChildren(node))
  );
}
var text2 = (value) => typeof value === "string" ? value : "";
var languages = {
  ru: "russian",
  en: "english",
  kk: "kazakh",
  uk: "ukrain",
  uz: "uzbek",
  hy: "armenian",
  bg: "bulgarian",
  tr: "turkish"
};
function languageFileUrl(id, language) {
  const folder2 = language === void 0 ? languages[text2(id)] ?? "russian" : languages[language] ?? language;
  return `x-local://lngs/${identifier(folder2, "language")}/const.xml`;
}
var folded = (value) => value.toLowerCase().replaceAll("ё", "е");
var matches = (search, values) => {
  if (search === void 0) return true;
  const where = values.map((value) => folded(value ?? ""));
  return folded(search).split(/\s+/).filter(Boolean).every((word) => {
    const stem = word.replace(
      /(?<=[а-я]{4})(?:ами|ями|ого|его|ому|ему|ов|ев|ам|ям|ах|ях|ом|ем|ых|их|ым|им|[аеиоуыэюяьй]{1,2})$/,
      ""
    );
    return where.some((value) => value.includes(stem));
  });
};
var nothingFound = (where, examples, search = "", one = "поле") => `Ничего не найдено: search ищет слова ${where}.${/\S\s+\S/.test(search) ? ` Все слова должны быть в одном ${one}: искать нужно по одному слову.` : ""} Можно попробовать слово из заголовка на языке сервера, часть имени латиницей (${examples}) или вызов без search.`;
var pageSize = (value) => Buffer.byteLength(JSON.stringify(value));
var usualFormUrl = (type) => `x-local://wtv/wtv_${type}.xmd`;
var udtDocumentFormUrl = (type) => `x-local://udt/udt_${type}.xmd`;
var isUdtForm = (value) => text2(value).startsWith("x-local://udt/");
var customUnreadable = "Документ с настраиваемыми полями прочитать не удалось: настраиваемых полей в ответе нет.";
function isFormMissingError(error) {
  if (error instanceof WsHcmApiError) return error.status === 500 || error.status === 404;
  return !(error instanceof HcmError) && !(error instanceof ArgumentError);
}
function remembered(cache, key, ttlMs, now, read) {
  const cached = cache.get(key);
  if (cached && cached.expires > now()) return cached.value;
  const reading = read();
  cache.set(key, { expires: now() + ttlMs, value: reading });
  reading.catch(() => {
    if (cache.get(key)?.value === reading) cache.delete(key);
  });
  return reading;
}
var SchemaReader = class _SchemaReader {
  constructor(applicationInfo, readForm, readDocument, ttlMs = _SchemaReader.TTL_MS, now = Date.now, readDocTypeTitles = async () => /* @__PURE__ */ new Map()) {
    this.applicationInfo = applicationInfo;
    this.readForm = readForm;
    this.readDocument = readDocument;
    this.ttlMs = ttlMs;
    this.now = now;
    this.readDocTypeTitles = readDocTypeTitles;
  }
  static TTL_MS = 6e4;
  forms = /* @__PURE__ */ new Map();
  shapes = /* @__PURE__ */ new Map();
  dictionaries = /* @__PURE__ */ new Map();
  documents = /* @__PURE__ */ new Map();
  customTypeTitles = /* @__PURE__ */ new Map();
  /** Найденный адрес формы по имени типа или каталога; ненайденный следующий вызов ищет заново. */
  formUrls = /* @__PURE__ */ new Map();
  fetches = 0;
  /** Сколько раз формы или общие документы запрашивались у сервера мимо кэша. */
  get serverReads() {
    return this.fetches;
  }
  fetchForm(url) {
    this.fetches++;
    return this.readForm(url);
  }
  fetchDocument(url) {
    this.fetches++;
    return this.readDocument(url);
  }
  /** Сбросить кэши форм, структур, словарей и общих документов. */
  invalidate() {
    this.forms.clear();
    this.shapes.clear();
    this.dictionaries.clear();
    this.documents.clear();
    this.customTypeTitles.clear();
    this.formUrls.clear();
  }
  /** Сбросить кэш общих документов (common, custom_templates) после записи объекта. */
  invalidateDocuments() {
    this.documents.clear();
    this.customTypeTitles.clear();
  }
  cached(cache, key, read) {
    return remembered(cache, key, this.ttlMs, this.now, read);
  }
  knownFormUrl(key) {
    const cached = this.formUrls.get(key);
    return cached && cached.expires > this.now() ? cached.value : void 0;
  }
  rememberFormUrl(key, url) {
    this.formUrls.set(key, { expires: this.now() + this.ttlMs, value: url });
  }
  form(url) {
    return this.cached(this.forms, url, () => this.fetchForm(url).then(parseForm));
  }
  /**
   * Типы полей для проверки после записи. Базовый тип отдаёт свои поля тому месту, которое его
   * называет: без них логическое true, отправленное серверу, не равнялось бы хранимому им 1.
   */
  async documentForm(url) {
    const samples = /* @__PURE__ */ new Map();
    return extractDocumentForm(await this.samples(url, samples), samples);
  }
  shared(info, id) {
    const url = text2(list(info.shared_docs).find((item) => item.id === id)?.url);
    if (!url)
      return Promise.reject(
        new HcmError("SCHEMA_METADATA", `Сервер не сообщил адрес общего документа ${id}.`)
      );
    return id === "common" ? this.fetchForm(url).then((source) => XmlDocument.parse(source).snapshot().data) : this.fetchDocument(url);
  }
  commonData(info) {
    return this.cached(this.documents, "common", () => this.shared(info, "common"));
  }
  /** Типы объектов, которые объявляет сервер; пустой список, если объявление не читается. */
  async declaredTypes(info) {
    const common = await this.commonData(info).catch(() => ({}));
    return list(data(common.exchange_object_types).exchange_object_type);
  }
  customData(info) {
    return this.cached(
      this.documents,
      "custom_templates",
      () => this.shared(info, "custom_templates")
    );
  }
  language(info, language) {
    const url = languageFileUrl(info.ui_lang_id, language);
    return this.cached(this.dictionaries, url, async () => {
      const value = await this.fetchDocument(url);
      return new Map(
        list(data(value.items).item ?? value.item).map((item) => [text2(item.id), text2(item.val)])
      );
    });
  }
  unknownType(info, type, declared = [], excludeSelfRow = false) {
    const catalogs = this.catalogs(info);
    const types = [
      ...catalogs.map((item) => text2(item.object_type)),
      ...declared.map((item) => text2(item.name))
    ].filter(Boolean);
    if (types.includes(type)) return void 0;
    const near = [
      ...catalogs.filter((item) => item.id === type),
      ...catalogs.filter((item) => isSimilarName(text2(item.id), type))
    ].map((item) => text2(item.object_type)).concat(types.filter((item) => isSimilarName(item, type)));
    const rows = catalogs.filter(
      (item) => !text2(item.object_type) && (!excludeSelfRow || text2(item.id) !== type) && text2(item.id).startsWith(type)
    ).map((item) => text2(item.id)).slice(0, 3);
    return new HcmError(
      "UNKNOWN_TYPE",
      `На сервере нет типа объекта ${type}.`,
      `${similarHint(near)}${rows.length ? `Каталог без своего типа объекта: ${rows.join(", ")} — его поля показывает схема по имени каталога. ` : ""}Типы объектов показывает schema.types.`
    );
  }
  /**
   * Имя, не являющееся типом объекта, отклоняется до записи. Проверке нужны списки сервера:
   * если их не прочитать, имя оставляется серверу.
   */
  async requireType(type) {
    const info = await this.applicationInfo().catch(() => void 0);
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
  async hasDocuments(info, type) {
    if (this.catalogs(info).some((item) => item.object_type === type)) return true;
    const declared = await this.declaredTypes(info);
    return !declared.length || declared.some((item) => item.name === type);
  }
  /**
   * Каталоги по базам, основная — первой: каталоги user_data и ещё нескольких типов лежат в базе
   * trash. Тип объекта сервер называет только у части каталогов. Рядом он перечисляет общие
   * списки (common.…): это не каталоги, и они пропускаются.
   */
  databases(info) {
    const databases = serverDatabases(info);
    const main = databases.find((db) => db.id === info.default_db_name) ?? databases[0];
    return (main ? [main, ...databases.filter((db) => db !== main)] : []).map(
      (db) => db.catalogs.filter((item) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(text2(item.id)))
    );
  }
  catalogs(info) {
    return this.databases(info).flat();
  }
  /** Каталоги с типом объекта; каталоги типа берутся из первой базы, где они есть. */
  typedCatalogs(info) {
    const seen = /* @__PURE__ */ new Set();
    return this.databases(info).flatMap((catalogs) => {
      const own = catalogs.filter((item) => text2(item.object_type) && !seen.has(item.object_type));
      for (const item of own) seen.add(item.object_type);
      return own;
    });
  }
  catalog(info, id) {
    return this.catalogs(info).find((item) => item.id === id);
  }
  /** Тип строк каталога: названный сервером или, если нет, по форме каталога. */
  async rowType(catalog) {
    const named = text2(catalog.object_type);
    if (named || !text2(catalog.form_url)) return named;
    return extractRowType(await this.form(text2(catalog.form_url)), text2(catalog.id));
  }
  /**
   * Каталоги, строки которых — объекты этого типа. У некоторых типов (event) сервер оставляет
   * каталог без имени: тогда засчитывается каталог, названный по типу, если форма согласна.
   */
  async catalogsOf(info, type) {
    const named = this.typedCatalogs(info).filter((item) => item.object_type === type);
    if (named.length || !type) return named;
    const plural = this.catalogs(info).find(
      (item) => item.id === `${type}s` && !text2(item.object_type)
    );
    return plural && await this.rowType(plural).catch(() => "") === type ? [{ ...plural, object_type: type }] : [];
  }
  async context(language) {
    const info = await this.applicationInfo();
    const notes = [];
    let unreadLanguage;
    const dictionary = await this.language(info, language).catch(() => {
      unreadLanguage = `Файл языка ${languageFileUrl(info.ui_lang_id, language)} прочитать не удалось: заголовков из него в ответе нет.`;
      notes.push(unreadLanguage);
      return /* @__PURE__ */ new Map();
    });
    const custom = await this.customData(info).catch(() => {
      notes.push(customUnreadable);
      return void 0;
    });
    return {
      info,
      dictionary,
      ...custom ? { custom } : {},
      ...unreadLanguage ? { unreadLanguage } : {},
      notes
    };
  }
  title(value, dictionary, translations) {
    if (value.startsWith("const=")) return dictionary.get(value.slice(6)) ?? "";
    const resolved = resolveTitleCall(value, dictionary, translations);
    if (resolved !== void 0) return resolved;
    return /^##(['"])([\s\S]*)\1##$/.exec(value)?.[2] ?? value;
  }
  typeTranslations(info, language) {
    const langCode = language === void 0 ? info.ui_lang_id ?? "ru" : Object.entries(languages).find(([, folder2]) => folder2 === language)?.[0] ?? language;
    const url = `x-local://i18n/common/${identifier(langCode, language === void 0 ? "ui_lang_id" : "language")}/const.json`;
    return this.cached(this.dictionaries, url, async () => {
      const source = await this.fetchForm(url);
      return new Map(
        Object.entries(data(JSON.parse(source))).map(([key, value]) => [key, text2(value)])
      );
    }).catch(() => /* @__PURE__ */ new Map());
  }
  typeTitle(definition, dictionary, translations) {
    const expression = text2(definition.title).trim();
    const resolved = resolveTitleCall(expression, dictionary, translations);
    if (resolved !== void 0) return resolved;
    const literal2 = /^'([^'\\]*)'$/.exec(expression);
    if (literal2) return literal2[1];
    const constant = text2(definition.web_const);
    return constant ? this.title(constant.startsWith("const=") ? constant : `const=${constant}`, dictionary) : "";
  }
  async samples(url, samples, visited = /* @__PURE__ */ new Set()) {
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
  async catalogFields(catalog, type, samples) {
    if (!catalog || !text2(catalog.form_url)) return /* @__PURE__ */ new Map();
    const catalogRoots = await this.samples(text2(catalog.form_url), samples);
    return extractCatalogFields(catalogRoots, text2(catalog.id), type, samples);
  }
  /**
   * Адрес формы документа типа: для пользовательского типа (`doc_type`) — `x-local://udt/udt_<тип>.xmd`
   * по каталогу из сведений о приложении; иначе обычный `wtv/wtv_<тип>.xmd`, а если его нет —
   * адрес из общего документа `common` (формы типов тестирования лежат вне `x-local://wtv`).
   */
  async typeFormUrl(type) {
    const known = this.knownFormUrl(type);
    if (known) return known;
    const info = await this.applicationInfo().catch(() => void 0);
    if (info) {
      if (this.typedCatalogs(info).some(
        (item) => item.object_type === type && isUdtForm(item.form_url)
      )) {
        const url2 = udtDocumentFormUrl(type);
        this.rememberFormUrl(type, url2);
        return url2;
      }
      const udtCatalog = this.catalog(info, type);
      if (udtCatalog && isUdtForm(udtCatalog.form_url)) {
        const url2 = text2(udtCatalog.form_url);
        this.rememberFormUrl(type, url2);
        return url2;
      }
    }
    const usual = usualFormUrl(type);
    let url = usual;
    try {
      await this.form(usual);
    } catch (error) {
      if (!isFormMissingError(error)) throw error;
      const declared = info ? await this.declaredTypes(info) : [];
      url = text2(declared.find((item) => item.name === type)?.form_url);
      if (!url) throw error;
    }
    this.rememberFormUrl(type, url);
    return url;
  }
  /** Структура документа одного типа с унаследованными полями; читается один раз на форму. */
  async documentShape(type, url) {
    const formUrl = url ?? await this.typeFormUrl(type);
    return this.cached(this.shapes, `${formUrl}#${type}`, async () => {
      const samples = /* @__PURE__ */ new Map();
      const roots = await this.samples(formUrl, samples);
      return extractDocumentShape(roots, type, samples);
    });
  }
  /** Структура одной строки каталога; каталог назван или находится по типу объекта его строк. */
  async catalogShape(selector) {
    const info = await this.applicationInfo();
    const catalogs = selector.catalog === void 0 ? await this.catalogsOf(info, selector.type ?? "") : [this.catalog(info, selector.catalog)].filter((item) => item !== void 0);
    if (catalogs.length !== 1) return void 0;
    const catalog = catalogs[0];
    return this.cached(this.shapes, `catalog#${text2(catalog.id)}`, async () => {
      const known = await this.catalogFields(catalog, await this.rowType(catalog), /* @__PURE__ */ new Map());
      const shape = {
        fields: /* @__PURE__ */ new Set(),
        repeated: /* @__PURE__ */ new Set(),
        types: /* @__PURE__ */ new Map()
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
  async explainQuery(catalogId, fields3) {
    const info = await this.applicationInfo();
    const catalog = this.catalog(info, catalogId);
    if (!catalog) {
      const near = [
        ...await this.catalogsOf(info, catalogId),
        ...this.catalogs(info).filter(
          (item) => isSimilarName(text2(item.id), catalogId) || isSimilarName(text2(item.object_type), catalogId)
        )
      ].map((item) => text2(item.id));
      return new HcmError(
        "UNKNOWN_CATALOG",
        `На сервере нет каталога ${catalogId}.`,
        `${similarHint(near)}Каталоги и их типы объектов показывает schema.types.`
      );
    }
    if (!fields3.length) return void 0;
    const type = await this.rowType(catalog);
    const known = await this.catalogFields(catalog, type, /* @__PURE__ */ new Map());
    const unknown = fields3.filter((field) => !known.has(field));
    if (!known.size || !unknown.length) return void 0;
    const names = [...known.keys()].filter((name2) => !name2.includes("."));
    const listed = `${names.slice(0, 30).join(", ")}${names.length > 30 ? `… (всего ${names.length})` : ""}`;
    return new HcmError(
      "UNKNOWN_CATALOG_FIELD",
      `В каталоге ${catalogId} нет поля: ${unknown.join(", ")}.`,
      await this.hasDocuments(info, type) ? `Поиск идёт по строкам каталога, не по документам: в schema.get для типа ${type} поля каталога отмечены query:true, остальные поля документа читает objects.get. Поля каталога: ${listed}.` : `Поля каталога: ${listed}; подробнее — schema.get по имени каталога ${catalogId}.`,
      { fields: unknown }
    );
  }
  async get(input, pageBytes = 16 * 1024) {
    const limit = boundedInteger(input.limit, 80, 1e3, "limit");
    const cursor = boundedInteger(input.cursor, 0, Number.MAX_SAFE_INTEGER, "cursor");
    const requestedType = input.type === void 0 ? void 0 : identifier(input.type, "type");
    const byType = input.url === void 0 ? requiredString(requestedType, "type") : void 0;
    let formUrl = byType === void 0 ? requiredString(input.url, "url") : usualFormUrl(byType);
    const { info, custom, dictionary, notes } = await this.context(input.language);
    try {
      if (byType !== void 0) formUrl = await this.typeFormUrl(byType);
      await this.form(formUrl);
    } catch (error) {
      if (byType === void 0 || !isFormMissingError(error)) throw error;
      const declared = await this.declaredTypes(info);
      const alternative = text2(this.catalog(info, byType)?.form_url);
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
      if (this.unknownType(info, byType, declared)) this.rememberFormUrl(byType, formUrl);
    }
    const samples = /* @__PURE__ */ new Map();
    const roots = await this.samples(formUrl, samples);
    const root = findFormRoot(roots, requestedType);
    if (!root)
      throw new HcmError(
        "FORM_TYPE_MISMATCH",
        "Тип объекта в форме не определён: запрошенного типа в ней нет, или типов несколько, а type не задан."
      );
    const type = nodeName(root);
    const catalog = (await this.catalogsOf(info, type))[0];
    const mistaken = requestedType === void 0 ? void 0 : this.catalog(info, requestedType);
    const rows = mistaken ? await this.rowType(mistaken).catch(() => "") : "";
    const byCatalog = !!rows && rows !== requestedType;
    const rowsOnly = byCatalog && !await this.hasDocuments(info, rows);
    if (byCatalog)
      notes.push(
        rowsOnly ? `${requestedType} — каталог без своего типа объекта: документов у его строк нет. Поля строки — под ${rows}; в условиях и fields поиска их пишут без этой приставки.` : `${requestedType} — имя каталога; поля его объектов показывает тип ${rows}, поля строки каталога — path:"${rows}".`
      );
    const query = await this.catalogFields(catalog, type, samples);
    let translations = hasI18nNodeTitle([
      .../* @__PURE__ */ new Set([root, ...samples.values(), ...query.values()])
    ]) ? await this.typeTranslations(info, input.language) : void 0;
    const { fields: fields3, methods } = extractFormFields(
      root,
      samples,
      query,
      (raw) => this.title(raw, dictionary, translations),
      notes
    );
    if (byCatalog)
      for (const key of (await this.catalogFields(mistaken, rows, samples)).keys()) {
        const field = fields3.get(`${rows}.${key}`);
        if (field) field.query = true;
      }
    for (const [path2, node] of query) {
      if (path2.includes(".") || fields3.has(path2) || methods.has(path2)) continue;
      const property = nodeAttr(node, "PROPERTY") === "1";
      const title = this.title(nodeAttr(node, "TITLE"), dictionary, translations);
      fields3.set(path2, {
        path: path2,
        type: nodeAttr(node, "TYPE") || "string",
        origin: "catalog",
        ...title ? { title } : {},
        ...nodeAttr(node, "FOREIGN-ARRAY") ? { references: nodeAttr(node, "FOREIGN-ARRAY") } : {},
        ...nodeAttr(node, "MULTIPLE") === "1" ? { multiple: true } : {},
        ...property ? { computed: true } : { query: true }
      });
    }
    const childCounts = /* @__PURE__ */ new Map();
    for (const path2 of fields3.keys()) {
      const dot = path2.lastIndexOf(".");
      if (dot > 0) {
        const parent = path2.slice(0, dot);
        childCounts.set(parent, (childCounts.get(parent) ?? 0) + 1);
      }
    }
    for (const [path2, count] of childCounts) {
      const parent = fields3.get(path2);
      if (parent) parent.children = count;
    }
    const template = data(custom?.[type]);
    const templateField = text2(template.template_field);
    const templates = [template];
    if (templateField) {
      if (input.kind === void 0)
        notes.push(
          `Вид объекта хранится в поле ${templateField}_id: его значение передаётся в kind, чтобы увидеть настраиваемые поля этого вида.`
        );
      else {
        const kind = list(data(data(custom?.[templateField]).items).item).find(
          (item) => text2(item.id) === input.kind
        );
        if (kind) templates.push(kind);
        else notes.push(`Вида ${input.kind} нет в списке ${templateField}.`);
      }
    }
    if (!translations && templates.some(
      (item) => [...list(data(item.fields).field), ...list(data(item.sheets).sheet)].some(
        (entry) => parseTitleCall(text2(entry.title))?.[0] === "i18n.t"
      )
    ))
      translations = await this.typeTranslations(info, input.language);
    for (const template2 of templates) {
      const sheets = new Map(
        list(data(template2.sheets).sheet).map((sheet) => [text2(sheet.id), text2(sheet.title)])
      );
      for (const item of list(data(template2.fields).field)) {
        const name2 = text2(item.name);
        if (!name2) continue;
        const field = {
          path: `custom_elems.custom_elem[name=${name2}].value`,
          name: name2,
          type: text2(item.type) || "string",
          origin: "custom"
        };
        const title = this.title(text2(item.title), dictionary, translations);
        const values = list(data(item.entries).entry).map((entry) => text2(entry.value)).filter(Boolean);
        const sheet = sheets.get(text2(item.sheet_id));
        if (title) field.title = title;
        if (item.is_required === "1" || item.is_required === "true" || item.is_required === true)
          field.required = true;
        if (text2(item.catalog)) field.references = text2(item.catalog);
        if (values.length) field.values = values;
        const sheetTitle = sheet && this.title(sheet, dictionary, translations);
        if (sheetTitle) field.sheet = sheetTitle;
        fields3.set(field.path, field);
      }
    }
    const search = input.search?.trim() ? input.search : void 0;
    const path = input.path ?? (rowsOnly && search === void 0 && fields3.has(rows) ? rows : void 0);
    const selected = [...fields3.values()].filter(
      (field) => (!input.origin || input.origin.includes(
        field.origin.split(":")[0]
      )) && (path !== void 0 ? field.path.startsWith(`${path}.`) && (input.deep || search !== void 0 || !field.path.slice(path.length + 1).includes(".")) : input.deep || search !== void 0 || field.origin === "custom" || !field.path.includes(".")) && matches(search, [field.path, field.name, field.title, field.references])
    );
    const element = path === void 0 ? void 0 : fields3.get(path);
    if (path !== void 0 && !element)
      notes.push(`Поля ${path} в типе ${type} нет: путь ищет search.`);
    const found = input.include?.includes("methods") ? [...methods.values()].filter((method) => matches(search, [method.name])) : void 0;
    if (search !== void 0 && !selected.length && !found?.length)
      notes.push(
        nothingFound(
          "в пути, заголовке поля и имени каталога, на который оно ссылается",
          "hire, mail",
          search,
          "поле"
        )
      );
    const result = {
      type,
      ...catalog ? { catalog: text2(catalog.id) } : {},
      formUrl,
      ...element ? { element } : {},
      fields: [],
      total: selected.length,
      notes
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
      const cursorOverhead = nextCursor < selected.length ? Buffer.byteLength(`,"nextCursor":${nextCursor}`) : 0;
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
    if (pageSize(result) > limitBytes || !result.fields.length && cursor < selected.length && limit > 0)
      throw new HcmError(
        "SCHEMA_PAGE_LIMIT",
        "Одно поле или методы формы не помещаются на страницу схемы: выборку нужно сузить."
      );
    return result;
  }
  async types(input = {}) {
    const limit = boundedInteger(input.limit, 50, 1e3, "limit");
    const cursor = boundedInteger(input.cursor, 0, Number.MAX_SAFE_INTEGER, "cursor");
    const { info, custom, dictionary, unreadLanguage, notes: unread } = await this.context();
    const translations = await this.typeTranslations(info);
    const common = await this.commonData(info);
    const definitions = list(data(common.exchange_object_types).exchange_object_type);
    const named = this.typedCatalogs(info);
    const hasUdt = named.some((item) => isUdtForm(item.form_url));
    const docTypeTitles = hasUdt ? await this.cached(this.customTypeTitles, "doc_types", () => this.readDocTypeTitles()).catch(
      () => /* @__PURE__ */ new Map()
    ) : /* @__PURE__ */ new Map();
    const unnamed = [];
    for (const definition of definitions) {
      const type = text2(definition.name);
      if (!type || named.some((item) => item.object_type === type)) continue;
      unnamed.push((await this.catalogsOf(info, type))[0] ?? { object_type: type });
    }
    const all = [...named, ...unnamed].map((catalog) => {
      const type = text2(catalog.object_type);
      const definition = definitions.find((item) => item.name === type);
      const title = this.typeTitle(definition ?? {}, dictionary, translations) || (isUdtForm(catalog.form_url) ? docTypeTitles.get(type) ?? "" : "");
      const template = data(custom?.[type]);
      return {
        type,
        ...text2(catalog.id) ? { catalog: text2(catalog.id) } : {},
        ...title ? { title } : {},
        ...custom && {
          customFields: text2(template.template_field) ? "by kind" : list(data(template.fields).field).length
        }
      };
    });
    const search = input.search?.trim() ? input.search : void 0;
    const types = all.filter((item) => matches(search, [item.type, item.catalog, item.title]));
    const listed = new Set(all.map((item) => item.catalog));
    const untyped = this.catalogs(info).filter((item) => !text2(item.object_type)).map((item) => text2(item.id)).filter(
      (id) => !listed.has(id) && (matches(search, [id]) || types.length <= 20 && types.some((item) => id.startsWith(`${item.type}_`)))
    );
    const rows = [...types, ...untyped.map((catalog) => ({ catalog }))];
    const page = rows.slice(cursor, cursor + limit);
    const searchNote = search !== void 0 && !types.length ? unreadLanguage : void 0;
    const notes = [
      ...page.some((item) => "type" in item) ? unread : searchNote ? [searchNote] : [],
      ...page.some((item) => !("type" in item)) ? [
        "Строка без type — каталог без своего типа объекта: документов у его строк нет, искать в нём можно, поля строки показывает схема по имени каталога."
      ] : [],
      ...search !== void 0 && !rows.length ? [
        nothingFound(
          "в имени типа, имени каталога и заголовке",
          "collab, group",
          search,
          "типе"
        )
      ] : []
    ];
    return {
      types: page,
      total: rows.length,
      ...cursor + limit < rows.length ? { nextCursor: cursor + limit } : {},
      ...notes.length ? { notes } : {}
    };
  }
};

// src/platform-errors.ts
function refusalHint(cause) {
  return `${cause ? `Обычная причина: ${cause}. ` : ""}Причину сервер в ответе не сообщает. Строка о ней может быть в логе xhttp за сегодня (последние строки показывает logs.follow); отклонённый запрос часто строки не оставляет.`;
}
var ADDRESS_HINT = "Проверить адрес и порт подключения: WTCTL_URL или baseUrl в файле подключений.";
var NO_BLIND_RETRY_HINT = "Не повторять серию вызовов вслепую: проверить связь (сеть, VPN, запущен ли сервер) через runtime.status и при отказе сообщить пользователю.";
var NO_BLIND_RETRY_STATUS_HINT = "Не повторять серию вызовов вслепую: проверить сеть, VPN или запущен ли сервер и сообщить пользователю.";
function network(reason, address, host, statusCheck) {
  const retryHint = statusCheck ? NO_BLIND_RETRY_STATUS_HINT : NO_BLIND_RETRY_HINT;
  const refusedRetryHint = statusCheck ? "Не повторять серию вызовов вслепую: проверить сеть или VPN и сообщить пользователю." : "Не повторять серию вызовов вслепую: проверить связь (сеть, VPN) через runtime.status и при отказе сообщить пользователю.";
  switch (reason) {
    case "refused":
      return {
        message: `Сервер ${address} не отвечает: соединение отклонено.`,
        hint: `Проверить, что сервер запущен. ${ADDRESS_HINT} ${refusedRetryHint}`
      };
    case "unknown_host":
      return {
        message: `Адрес сервера не найден: ${host}.`,
        hint: `${ADDRESS_HINT} ${retryHint}`
      };
    case "unreachable":
      return {
        message: `Сервер ${address} недоступен по сети.`,
        hint: `${ADDRESS_HINT} ${retryHint}`
      };
    case "certificate":
      return {
        message: `Сертификат сервера ${address} не прошёл проверку.`,
        hint: "Если сертификат выпущен внутренним центром сертификации, нужно указать его корневой сертификат в переменной NODE_EXTRA_CA_CERTS."
      };
    case "tls":
      return {
        message: `Не удалось установить защищённое соединение с ${address}.`,
        hint: "Проверить схему в адресе подключения: https для защищённого порта, http для обычного."
      };
    case "not_http":
      return { message: `По адресу ${address} отвечает не сервер HTTP.`, hint: ADDRESS_HINT };
    case "redirect":
      return {
        message: `Сервер ${address} перенаправляет запросы на другой адрес.`,
        hint: "Нужно указать в подключении конечный адрес сервера, например с https вместо http."
      };
    case "timeout":
      return {
        message: `Сервер ${address} не ответил за отведённое время.`,
        hint: `Проверить, что сервер работает. Для долгих операций увеличить timeoutMs подключения. ${retryHint}`
      };
    case "reset":
      return {
        message: `Соединение с ${address} оборвалось.`,
        hint: `Проверить, что сервер работает. ${retryHint}`
      };
    case "aborted":
      return { message: `Запрос к ${address} прерван.` };
    default:
      return {
        message: `Запрос к ${address} не выполнен: нет связи с сервером.`,
        hint: `Проверить, что сервер запущен. ${ADDRESS_HINT} ${retryHint}`
      };
  }
}
function platformFailure(error, baseUrl, usualCause, indeterminate = false, statusCheck = false) {
  const retryHint = statusCheck ? NO_BLIND_RETRY_STATUS_HINT : NO_BLIND_RETRY_HINT;
  let address = baseUrl.replace(/\/+$/, "");
  let host = address;
  try {
    const url = new URL(baseUrl);
    address = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
    host = url.hostname;
  } catch {
  }
  const status = error.status;
  if (status === void 0) {
    if (error.kind === "http") {
      const reason = typeof error.details?.network === "string" ? error.details.network : "reset";
      const text4 = network(reason, address, host, statusCheck);
      if (!indeterminate) return text4;
      return {
        message: text4.message,
        hint: `Запрос на запись ушёл, а ответа нет: проверить, прошла ли запись, прежде чем повторять.${reason === "timeout" ? " Для долгих операций — увеличить timeoutMs подключения." : ""}`
      };
    }
    if (error.kind === "auth")
      return {
        message: "Не заданы имя пользователя и пароль подключения.",
        hint: "Нужно задать WTCTL_USERNAME и WTCTL_PASSWORD (для MCP-сервера — в env его записи) или создать файл подключений: wtctl config init."
      };
    if (error.requestSent === false) return { message: error.message };
    if (error.kind === "cleanup") return { message: "Не удалось закрыть сессию на сервере." };
    return {
      message: "Ответ сервера не соответствует ожидаемому виду.",
      hint: "Если так отвечает любая операция, по адресу подключения может работать не сервер WebSoft HCM или его версия не поддерживается: выполнить runtime.check."
    };
  }
  if (status === 401)
    return {
      message: "Сервер отказал во входе (HTTP 401).",
      hint: "Проверить имя пользователя и пароль подключения."
    };
  if (status === 403)
    return {
      message: "Сервер запретил запрос (HTTP 403).",
      hint: "У пользователя подключения нет прав на это действие."
    };
  if (status === 500)
    return { message: "Сервер отклонил запрос (HTTP 500).", hint: refusalHint(usualCause) };
  if (status === 404)
    return {
      message: "Сервер ответил HTTP 404: по этому адресу ничего нет.",
      hint: "Если так отвечает любая операция, проверить адрес подключения: по нему может работать не сервер WebSoft HCM."
    };
  if (status === 502 || status === 503 || status === 504)
    return {
      message: `Сервер недоступен (HTTP ${status}).`,
      hint: indeterminate ? `Запрос на запись ушёл, а промежуточный сервер ответил HTTP ${status}: проверить, прошла ли запись, прежде чем повторять. ${retryHint}` : `Так отвечает промежуточный сервер, когда сам сервер WebSoft HCM остановлен или перегружен. ${retryHint}`
    };
  if (error.requestSent === false) return { message: error.message };
  if (status >= 200 && status < 300)
    return { message: `Сервер ответил HTTP ${status}, но разобрать ответ не удалось.` };
  return { message: `Сервер ответил ошибкой HTTP ${status}.` };
}

// src/self-check.ts
var CheckFailure = class extends Error {
};
var networkLossChecks = /* @__PURE__ */ new WeakSet();
function checkHasNetworkLoss(data2) {
  return networkLossChecks.has(data2);
}
async function checkServer(config, invoke) {
  const report = {
    permissions: config.permissions,
    checks: [],
    summary: { ok: 0, failed: 0, skipped: 0 }
  };
  let info = {};
  const rows = (value) => Array.isArray(value) ? value.filter((v) => v && typeof v === "object") : [];
  const text4 = (value, max = 128) => {
    const result = requiredString(value, "ответ проверки");
    if (result.length > max) throw new Error();
    return result;
  };
  const probe = async (name2, id, args = {}, accept = (_) => {
  }) => {
    const skipped = name2 !== "login" && report.checks[0]?.result === "failed" ? "сессия не открыта" : name2 === "execute" && !config.permissions.execute ? `выполнение кода не разрешено подключением. ${permissionHint(config, "execute")}` : void 0;
    if (skipped) {
      report.checks.push({ name: name2, result: "skipped", reason: skipped });
      return;
    }
    const controller = new AbortController();
    let late = false;
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          late = true;
          controller.abort();
          reject(new Error());
        }, config.timeoutMs);
      });
      const pending = invoke(id, args, controller.signal);
      pending.catch(() => {
      });
      accept(await Promise.race([pending, timeout]));
      report.checks.push({ name: name2, result: "ok" });
    } catch (error) {
      const status = error instanceof WsHcmApiError ? error.status : void 0;
      if (late || error instanceof WsHcmApiError && error.kind === "http" && (status === void 0 || name2 !== "portal" && (status === 502 || status === 503 || status === 504))) {
        networkLossChecks.add(report);
      }
      const explained = error instanceof WsHcmApiError && (name2 === "login" || status === void 0) ? platformFailure(error, config.baseUrl) : void 0;
      const reason = late ? "превышено время проверки" : error instanceof CheckFailure ? error.message : status === 500 && name2 === "portal" ? "HTTP 500: проверить порт в объекте «хост» и адрес подключения" : explained ? [explained.message, explained.hint].filter(Boolean).join(" ") : status !== void 0 ? `HTTP ${status}` : error instanceof HcmError ? `проверка не пройдена: ${error.code}` : "проверка не пройдена";
      report.checks.push({ name: name2, result: "failed", reason });
    } finally {
      clearTimeout(timer);
    }
  };
  await probe("login", "native.session.open", {}, (v) => {
    if (inputObject(v).opened !== true) throw new Error();
  });
  await probe("version", "runtime.status", {}, (v) => {
    report.version = text4(inputObject(v).version);
  });
  await probe("appInfo", "native.spxml2.getAppInfo", { fastStart: true }, (v) => {
    info = inputObject(v);
    if (typeof info.ui_lang_id === "string") report.language = text4(info.ui_lang_id, 16);
    const database2 = serverDatabases(info).find((db) => db.id === text4(info.default_db_name));
    if (!database2?.catalogs.length) throw new Error();
  });
  await probe(
    "query",
    "runtime.query",
    { catalog: "collaborators", limit: 1, fields: ["id"] },
    (v) => {
      if (inputObject(v).incomplete === true)
        throw new CheckFailure("база данных отвергла запрос; причина — в логе spxml_unibridge");
    }
  );
  await probe("document", "objects.get", {
    url: rows(info.shared_docs).find((doc) => doc.id === "custom_templates")?.url
  });
  await probe("schema", "schema.get", { type: "collaborator", cursor: 0 }, (v) => {
    const fields3 = rows(inputObject(v).fields);
    if (!fields3.length || !fields3.some((f) => String(f.origin).startsWith("inherited:")))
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

// src/server-info.ts
var fields2 = ["sys_db_capability", "catalog_limits", "version_server", "os_type"];
var maxCatalogXmlBytes = 256 * 1024;
var maxCatalogRows = 4096;
function signedInteger(value) {
  if (!/^(?:0x[0-9a-fA-F]{1,16}|[+-]?\d{1,20})$/.test(value)) throw new Error();
  const integer3 = BigInt(value);
  if (integer3 < -0x8000000000000000n || integer3 > 0x7fffffffffffffffn) throw new Error();
  return value;
}
function database(mask) {
  if ((mask & 1n) === 0n) return "xml";
  if ((mask & 0x10000n) !== 0n) return "mssql";
  if ((mask & 0x20000n) !== 0n) return "oracle";
  if ((mask & 0x8000n) !== 0n) return "azure";
  return (mask & 0x200000000n) !== 0n ? "postgresql" : "other";
}
function catalogLimits(source) {
  if (Buffer.byteLength(source) > maxCatalogXmlBytes) throw new Error();
  const document = parseXml(source);
  exactKeys(document, ["catalogs"]);
  const root = document.catalogs;
  if (typeof root === "string" && root.trim() === "") return [];
  const container = object3(root);
  exactKeys(container, ["catalog", "#text"]);
  if (!blank(container["#text"])) throw new Error();
  const children2 = container.catalog;
  const rows = children2 === void 0 ? [] : Array.isArray(children2) ? children2 : [children2];
  if (rows.length > maxCatalogRows) throw new Error();
  const names = /* @__PURE__ */ new Set();
  return rows.map((value) => {
    const row = object3(value);
    exactKeys(row, ["name", "max_records_num", "#text"]);
    if (!blank(row["#text"]) || typeof row.name !== "string" || typeof row.max_records_num !== "string")
      throw new Error();
    const name2 = row.name;
    if (name2.length === 0 || name2.length > 512 || names.has(name2)) throw new Error();
    names.add(name2);
    return { objectTypeName: name2, maxRecordsNum: signedInteger(row.max_records_num) };
  });
}
function parseServerInfo(response, profile = "native") {
  try {
    if (profile !== "native" && profile !== "web") throw new Error();
    const { rpc, result } = strictResponse(response);
    if (rpc.valueType !== void 0 && !isType(rpc.valueType, "object") || !blank(rpc.lexicalValue))
      throw new Error();
    exactKeys(result, ["@_VALUE-TYPE", "#text", ...fields2]);
    if (!isType(result["@_VALUE-TYPE"], "object") || !blank(result["#text"])) throw new Error();
    const capabilityMask = signedInteger(typedText(result.sys_db_capability, "integer"));
    const versionServer = typedText(result.version_server, "string");
    const osType = typedText(result.os_type, "string");
    if (versionServer.length === 0 || versionServer.length > 256 || !["windows", "linux"].includes(osType))
      throw new Error();
    return freezeRegistry({
      profile,
      versionServer,
      osType,
      capabilityMask,
      database: database(BigInt(capabilityMask)),
      catalogLimits: catalogLimits(typedText(result.catalog_limits, "string"))
    });
  } catch {
    throw new HcmError(
      "SERVER_INFO_RESPONSE",
      "Сервер вернул сведения о себе в неожиданном виде.",
      "Ожидаются четыре поля функции ms_tools.get_admin_init_server_data: sys_db_capability, catalog_limits, version_server, os_type. Её ответ как есть покажет rpc.call."
    );
  }
}
async function readServerInfo(server, profile = "native") {
  return parseServerInfo(
    await server.read(`${profile}.rpc.call`, {
      target: "ms_tools.get_admin_init_server_data",
      args: []
    }),
    profile
  );
}

// src/operations/connection.ts
var checkFailed = (data2) => {
  const check = data2;
  if (!(check.summary.failed > 0)) return void 0;
  return {
    code: "CHECK_FAILED",
    message: `Проверка подключения не пройдена: ${check.checks.filter((item) => item.result === "failed").map((item) => item.name).join(", ")}.`,
    hint: check.checks.find((item) => item.result === "failed")?.reason ?? "Причины — в data.checks.",
    retryable: false,
    ...checkHasNetworkLoss(check) ? { details: { networkLoss: true } } : {}
  };
};
var connectionOperations = [
  operation({
    id: "server.info",
    effect: "read",
    description: "Сведения, которые сервер отдаёт админке при запуске: версия, операционная система, маска возможностей, ограничения на число записей по типам объектов; в профиле native ещё папки: в dataFolders запись и удаление файлов идут под правом write, в codeFolders нужны права write и execute (удаление там идёт кодом на сервере). Маска — не права пользователя, ограничения — не список каталогов. profile: native (по умолчанию) или web.",
    inputSchema: schema({ profile: { type: "string", enum: ["native", "web"] } }),
    summary: "Версия, операционная система и ограничения сервера.",
    run: async (context, args) => {
      const info = await readServerInfo(context.server, args.profile === "web" ? "web" : "native");
      const folders = info.profile === "native" ? await context.files.folders() : void 0;
      return folders ? { ...info, dataFolders: folders.data, codeFolders: folders.code } : info;
    }
  }),
  operation({
    id: "runtime.status",
    effect: "read",
    description: "Проверить связь: версия сервера, база данных (database), userId и права подключения. Ничего не меняет.",
    inputSchema: schema({}),
    run: async (context) => {
      const version = await context.server.read("native.rpc.call", {
        target: "tools.get_version",
        args: [rpcArgument("wtv")]
      });
      const info = await context.server.applicationInfo().catch(() => void 0);
      const userId = typeof info?.auth_object_url === "string" ? parsePhysicalDocumentId(info.auth_object_url) : void 0;
      const database2 = (await readServerInfo(context.server).catch(() => void 0))?.database;
      return {
        connection: context.config.name,
        baseUrl: context.config.baseUrl,
        version: scalar(findXmlNode(version, "Result"), "версии"),
        ...database2 ? { database: database2 } : {},
        ...userId ? { userId } : {},
        operationCount: context.operationCount,
        permissions: context.config.permissions
      };
    }
  }),
  operation({
    id: "runtime.check",
    effect: "read",
    description: "Проверить подключение по шагам: вход, версия, запрос, документ, схема, библиотеки, логи, портал; при праве execute — ещё код RESULT = [1 + 1]. Запись не проверяется.",
    inputSchema: schema({}),
    reply: { store: "never", failed: checkFailed },
    run: (context) => checkServer(
      context.config,
      (id, input, signal) => context.pipeline.invoke(id, input, signal)
    )
  })
];

// src/files.ts
import { createHash as createHash2 } from "node:crypto";
import { open as open2, writeFile } from "node:fs/promises";
import { isAbsolute as isAbsolute2, resolve as resolve3 } from "node:path";

// src/local-file.ts
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { constants, copyFile, link, open, rename, stat, unlink } from "node:fs/promises";
import { isAbsolute, resolve as resolve2 } from "node:path";
var MAX_LOCAL_TEXT_FILE_BYTES = 16 * 1024 * 1024;
var mcpLocalFileRules = new AsyncLocalStorage();
function withMcpLocalFileRules(run) {
  return mcpLocalFileRules.run(true, run);
}
function isMcpLocalFileContext() {
  return mcpLocalFileRules.getStore() === true;
}
async function readLocalUtf8File(filePath, options = {}) {
  const mcp = options.mcp === true;
  const maxBytes = MAX_LOCAL_TEXT_FILE_BYTES;
  const unreadable = mcp ? "mcp.file_unreadable" : "FILE_UNREADABLE";
  const tooLarge = mcp ? "mcp.file_too_large" : "FILE_TOO_LARGE";
  const suffix = options.codeFile ? " с кодом" : "";
  const fail = (code, message, hint) => new HcmError(code, message, hint, options.details);
  const pathHint = mcp ? "Проверь путь: он задаётся полным, файл читается на компьютере, где запущен MCP-сервер." : "Проверить путь к файлу на этом компьютере.";
  const fileHint = mcp ? `Укажи полный путь к обычному файлу${suffix}.` : "Указать путь к обычному файлу.";
  const sizeHint = options.codeFile ? "Уменьши файл с кодом или раздели обработку на несколько вызовов." : mcp ? "Уменьши размер файла (предел 16 МиБ)." : "Уменьшить размер файла (предел 16 МиБ).";
  if (filePath.includes("\0"))
    throw fail(unreadable, "В пути к файлу есть нулевой символ.", pathHint);
  if (mcp && !isAbsolute(filePath))
    throw fail(
      unreadable,
      `Путь к файлу${suffix} должен быть полным.`,
      "Задай полный путь к файлу на компьютере, где запущен MCP-сервер."
    );
  const target2 = mcp ? filePath : resolve2(filePath);
  let bytes;
  let handle;
  try {
    handle = await open(target2, "r");
    const info = await handle.stat();
    if (info.isDirectory())
      throw fail(unreadable, `По этому пути папка, а нужен файл${suffix}.`, fileHint);
    if (!info.isFile()) throw fail(unreadable, `По этому пути не файл${suffix}.`, fileHint);
    if (info.size > maxBytes)
      throw fail(tooLarge, `Файл${suffix} превышает предел 16 МиБ.`, sizeHint);
    const chunks = [];
    let total = 0;
    const scratch = Buffer.allocUnsafe(65536);
    for (; ; ) {
      const { bytesRead } = await handle.read(scratch, 0, scratch.length, null);
      if (bytesRead === 0) break;
      if ((total += bytesRead) > maxBytes)
        throw fail(tooLarge, `Файл${suffix} превышает предел 16 МиБ.`, sizeHint);
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
    }
    bytes = Buffer.concat(chunks, total);
  } catch (error) {
    if (error instanceof HcmError) throw error;
    const code = error?.code;
    if (code === "ENOENT") throw fail(unreadable, `Файл${suffix} не найден.`, pathHint);
    if (code === "EISDIR" || code === "EPERM" && (await stat(target2).catch(() => void 0))?.isDirectory())
      throw fail(unreadable, `По этому пути папка, а нужен файл${suffix}.`, fileHint);
    if (code === "EACCES" || code === "EPERM")
      throw fail(
        unreadable,
        `Нет прав на чтение файла${suffix}.`,
        mcp ? "Проверь права доступа к файлу на компьютере, где запущен MCP-сервер." : "Проверить права доступа к файлу на этом компьютере."
      );
    throw fail(unreadable, `Файл${suffix} не прочитан.`, pathHint);
  } finally {
    await handle?.close().catch(() => void 0);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw fail(
      unreadable,
      `Файл${suffix} должен быть текстом UTF-8.`,
      mcp ? "Сохрани файл в кодировке UTF-8 и повтори." : "Сохранить файл в кодировке UTF-8 и повторить."
    );
  }
}
async function saveLocalFile(path, overwrite, fill, argument = "path") {
  if (path.includes("\0"))
    throw new HcmError("INVALID_ARGUMENT", `${argument}: в пути есть нулевой символ.`);
  const target2 = resolve2(path);
  const existing = await stat(target2).catch(() => void 0);
  if (existing?.isDirectory())
    throw new HcmError(
      "INVALID_ARGUMENT",
      `${argument}: по этому пути папка, а нужен путь к файлу.`,
      "К пути нужно добавить имя файла."
    );
  if (existing && !overwrite) throw fileExists();
  const local2 = (error) => {
    if (error.code === "EEXIST") throw fileExists();
    if (error.code === "ENOENT")
      throw new HcmError(
        "FOLDER_NOT_FOUND",
        "Папки для файла нет.",
        "Сначала нужно создать папку."
      );
    throw saveFailed(error);
  };
  const temporary = `${target2}.${randomUUID()}.tmp`;
  let file = await open(temporary, "wx", 384).catch(local2);
  try {
    await fill(file).catch((error) => {
      throw typeof error?.syscall === "string" ? saveFailed(error) : error;
    });
    await file.close();
    file = void 0;
    const bytes = (await stat(temporary)).size;
    if (overwrite) await rename(temporary, target2).catch(local2);
    else
      await link(temporary, target2).catch((error) => {
        if (error.code === "EEXIST") local2(error);
        return copyFile(temporary, target2, constants.COPYFILE_EXCL).catch(local2);
      });
    return bytes;
  } finally {
    await file?.close().catch(() => {
    });
    await unlink(temporary).catch(() => {
    });
  }
}
function fileExists() {
  return new HcmError(
    "FILE_EXISTS",
    "Файл по этому пути уже есть.",
    "Нужно разрешить замену файла (overwrite) или выбрать другой путь."
  );
}
function saveFailed(error) {
  return new HcmError(
    "FILE_SAVE_FAILED",
    `Не удалось записать файл на этом компьютере${error.code ? ` (${error.code})` : ""}.`,
    "Проверить права на папку и свободное место на диске или выбрать другой путь."
  );
}

// src/scripts.ts
import { randomUUID as randomUUID2 } from "node:crypto";

// src/hcm-server.ts
import { AsyncLocalStorage as AsyncLocalStorage2 } from "node:async_hooks";
var activeSignal = new AsyncLocalStorage2();
function currentRequestSignal() {
  return activeSignal.getStore();
}
function sleepAbortable(ms, signal) {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve4) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve4();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve4();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
function withRequestSignal(signal, fn) {
  if (signal === void 0) return fn();
  const parent = activeSignal.getStore();
  const effective = parent === void 0 || parent === signal ? signal : AbortSignal.any([parent, signal]);
  return activeSignal.run(effective, fn);
}
function refuseUnowned(id, args, refused) {
  const effect = nativeEffect(id, args);
  if (effect !== void 0 && refused(effect))
    throw new Error(`${id}: запрос, который может изменить сервер, без владельца исхода записи`);
}
var HcmServer = class {
  constructor(port) {
    this.port = port;
  }
  appInfo;
  /** Запрос операции, которую реестр считает чтением. Всё остальное обязано сказать, что это. */
  async call(id, args, outcome) {
    const signal = activeSignal.getStore();
    if (!outcome) {
      refuseUnowned(id, args, (effect) => effect !== "read");
      return this.port.call(id, args, signal);
    }
    const withdraw = outcome.sending();
    try {
      return await this.port.call(id, args, signal);
    } catch (error) {
      if (error instanceof WsHcmApiError && error.requestSent === false || error instanceof ArgumentError || refusedAtDoor(error))
        withdraw();
      throw error;
    }
  }
  /** Только чтение, хотя операция умеет больше (xQuery, rpc.call); запись реестра отклоняется. */
  async read(id, args) {
    refuseUnowned(id, args, (effect) => effect === "write");
    return this.port.call(id, args, activeSignal.getStore());
  }
  /** Чтение реестра с двоичным ответом потоком: read получает тело. */
  async stream(id, args, read) {
    refuseUnowned(id, args, (effect) => effect !== "read");
    return this.port.stream(id, args, read, activeSignal.getStore());
  }
  /** Сведения о приложении, хранятся 30 секунд; отклонённый или битый ответ не хранится. */
  async applicationInfo(fresh = false) {
    if (fresh || !this.appInfo || this.appInfo.expires <= Date.now()) {
      const value = this.call("native.spxml2.getAppInfo", { fastStart: true }).then(
        (raw) => inputObject(raw, "сведения о приложении")
      );
      this.appInfo = { expires: Date.now() + 3e4, value };
      value.catch(() => {
        if (this.appInfo?.value === value) this.appInfo = void 0;
      });
    }
    return this.appInfo.value;
  }
  /** Сбросить кэш сведений о приложении после операции, способной изменить настройки сервера. */
  invalidateApplicationInfo() {
    this.appInfo = void 0;
  }
  /**
   * Код, подготовленный prepareScript, выполняется на сервере; ответ проверяется на
   * перехваченную ошибку. `idle` по ответу узнаёт, что код ничего не сделал: отметка снимается.
   */
  async runCode(script, outcome, idle) {
    outcome.note({ executionId: script.executionId });
    const withdraw = outcome.sending();
    try {
      const data2 = scriptResult(
        await this.port.call("web.rpc.call", script.request, activeSignal.getStore()),
        script.executionId
      );
      if (idle?.(data2)) withdraw();
      return data2;
    } catch (error) {
      if (error instanceof WsHcmApiError && error.requestSent === false || error instanceof ArgumentError || error instanceof HcmError && error.mutationOutcome === "not_sent" || refusedAtDoor(error))
        withdraw();
      throw error;
    }
  }
};

// src/scripts.ts
var TARGET = "ms_tools.evaluate_remote_collection_obj";
var FORM = "x-local://wtv/wtv_remote_collection.xmd";
var DEFAULT_AGENT_WAIT_TIMEOUT_MS = 12e4;
var MIN_AGENT_WAIT_TIMEOUT_MS = 1e3;
var MAX_AGENT_WAIT_TIMEOUT_MS = 36e5;
var DEFAULT_AGENT_STATUS_LIMIT = 20;
var MAX_AGENT_STATUS_LIMIT = 200;
var AGENT_POLL_DELAYS_MS = [250, 500, 1e3, 2e3];
var AGENT_MISSING_GRACE_MS = 2e3;
var AGENT_FINISHED_CAPACITY = 100;
var DEFAULT_AGENT_WAIT_CLOCK = {
  now: () => Date.now(),
  sleep: sleepAbortable
};
var agentWaitClock = DEFAULT_AGENT_WAIT_CLOCK;
function scriptStoredResultId(result) {
  const id = result.meta.resultId ?? result.data?.resultId;
  return typeof id === "string" ? id : void 0;
}
var localOperationFailure = (operationId, connection, startedAt, error) => ({
  ok: false,
  error,
  meta: { operationId, connection, durationMs: Math.round(performance.now() - startedAt) }
});
async function readAllStoredJson(readPage, resultId, options) {
  const startedAt = performance.now();
  let connection = options.connection;
  const fail = (code, message, details) => localOperationFailure("results.read", connection, startedAt, {
    code,
    message,
    retryable: false,
    ...details ? { details } : {}
  });
  const chunks = [];
  let offset = 0;
  while (offset !== void 0) {
    if (options.signal?.aborted) return fail("ABORTED", "Чтение сохранённого результата прервано.");
    const chunk = await readPage(offset);
    connection = chunk.meta.connection;
    if (!chunk.ok) return chunk;
    const data2 = chunk.data;
    if (data2?.format !== "json" || typeof data2.text !== "string")
      return fail("RESULT_INVALID", "Сохранённый результат вернул неожиданный формат страницы.", {
        resultId
      });
    chunks.push(data2.text);
    if (data2.nextOffset === void 0) offset = void 0;
    else if (Number.isSafeInteger(data2.nextOffset) && data2.nextOffset > offset)
      offset = data2.nextOffset;
    else
      return fail(
        "RESULT_INVALID",
        "Сохранённый результат вернул неверное смещение следующей страницы.",
        { resultId }
      );
  }
  if (options.signal?.aborted) return fail("ABORTED", "Чтение сохранённого результата прервано.");
  try {
    return {
      ok: true,
      data: JSON.parse(chunks.join("")),
      meta: {
        operationId: "results.read",
        connection,
        durationMs: Math.round(performance.now() - startedAt)
      }
    };
  } catch {
    return fail("RESULT_INVALID", "Сохранённый результат не разбирается как JSON.", { resultId });
  }
}
async function executeScriptJson(call, code, params, options) {
  const startedAt = performance.now();
  if (options.signal?.aborted)
    return localOperationFailure("execute.script", options.connection, startedAt, {
      code: "ABORTED",
      message: "Выполнение кода на сервере прервано.",
      retryable: false,
      mutationOutcome: "not_sent"
    });
  if (typeof code !== "string" || !code.trim())
    return localOperationFailure("execute.script", options.connection, startedAt, {
      code: "INVALID_ARGUMENT",
      message: "code: нужна непустая строка.",
      retryable: false,
      mutationOutcome: "not_sent",
      details: { path: "code" }
    });
  const field = `__wtctl_json_${randomUUID2().replaceAll("-", "")}`;
  const raw = await call("execute.script", {
    code: `${code}
;RESULT = [{ ${field}: EncodeJson(RESULT) }];`,
    ...params === void 0 ? {} : { params }
  });
  if (!raw.ok) return raw;
  const confirmedFail = (errCode, message, hint, details, connection = raw.meta.connection) => localOperationFailure(raw.meta.operationId, connection, startedAt, {
    code: errCode,
    message,
    hint: `Код уже выполнен на сервере: не повторять без проверки. ${hint}`,
    retryable: false,
    mutationOutcome: "confirmed",
    ...details ? { details } : {}
  });
  let scriptData = raw.data;
  if (raw.meta.truncated === true) {
    const resultId = scriptStoredResultId(raw);
    if (!resultId)
      return confirmedFail(
        "RESULT_TRUNCATED",
        "Код выполнен, но полный результат отсутствует в ответе.",
        "Проверить meta и настройку outputLimitBytes."
      );
    const full = await readAllStoredJson(
      (offset) => call("results.read", { resultId, offset, limit: 65536, format: "json" }),
      resultId,
      options
    );
    if (!full.ok || full.meta.truncated === true) {
      const readError = full.ok ? void 0 : full.error;
      const hint = options.readStoredHint ?? "Сохранённый ответ читает results.read по resultId.";
      return confirmedFail(
        readError?.code ?? "SCRIPT_RESPONSE",
        readError?.message ?? "Код выполнен, но не удалось дочитать сохранённый результат JSON.",
        `${hint}${readError?.hint ? ` ${readError.hint}` : ""}`,
        { ...readError?.details ?? {}, resultId },
        full.meta.connection
      );
    }
    scriptData = full.data;
  }
  const record2 = scriptData;
  const executionId = typeof record2?.executionId === "string" ? record2.executionId : void 0;
  const first = Array.isArray(record2?.result) && record2.result.length === 1 ? record2.result[0] : void 0;
  const firstObj = first && typeof first === "object" && !Array.isArray(first) ? first : void 0;
  const encoded = firstObj && Object.hasOwn(firstObj, field) && Object.keys(firstObj).length === 1 && typeof firstObj[field] === "string" ? firstObj[field] : void 0;
  if (encoded === void 0 || executionId === void 0)
    return confirmedFail(
      "SCRIPT_RESPONSE",
      "Код выполнен, но сервер вернул результат в неожиданном виде.",
      "Не использовать return на верхнем уровне кода и присвоить сериализуемое значение переменной RESULT.",
      executionId === void 0 ? void 0 : { executionId }
    );
  try {
    return {
      ok: true,
      data: { result: JSON.parse(encoded), executionId },
      meta: {
        operationId: raw.meta.operationId,
        connection: raw.meta.connection,
        durationMs: Math.round(performance.now() - startedAt)
      }
    };
  } catch {
    return confirmedFail(
      "SCRIPT_RESPONSE",
      "Код выполнен, но сервер вернул некорректный JSON из EncodeJson(RESULT).",
      "Проверить, что в RESULT нет несериализуемых объектов XmElem, Date или управляющих символов.",
      { executionId }
    );
  }
}
function paramsJson(params) {
  const value = inputObject(params, "params");
  try {
    return JSON.stringify(value);
  } catch {
    throw new HcmError(
      "INVALID_ARGUMENT",
      "params: значение нельзя записать как JSON.",
      "Большое целое передаётся строкой; объект не может ссылаться на самого себя."
    );
  }
}
var ES6_DECLARATION_BOUNDARY_WORDS = /* @__PURE__ */ new Set(["else", "do"]);
var ES6_NON_DECLARATION_PREV_WORDS = /* @__PURE__ */ new Set([
  "var",
  "function",
  "catch",
  "typeof",
  "throw",
  "case",
  "in",
  "new",
  "delete",
  "void"
]);
var ES6_KEYWORDS_NOT_BINDING = /* @__PURE__ */ new Set([
  "in",
  "instanceof",
  "of",
  "typeof",
  "void",
  "delete",
  "new",
  "return",
  "throw",
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "default",
  "break",
  "continue",
  "try",
  "catch",
  "finally",
  "function",
  "var",
  "true",
  "false",
  "null",
  "this",
  "with"
]);
var EXPR_CONTINUATION_CHARS = /* @__PURE__ */ new Set([
  "=",
  ",",
  "?",
  "+",
  "-",
  "*",
  "/",
  "%",
  "&",
  "|",
  "^",
  "!",
  "~",
  "<",
  ">",
  "[",
  "("
]);
function isIdentStart(ch) {
  return ch >= "a" && ch <= "z" || ch >= "A" && ch <= "Z" || ch === "_" || ch === "$";
}
function isIdentPart(ch) {
  return isIdentStart(ch) || ch >= "0" && ch <= "9";
}
function nextSameLineToken(source, start) {
  let index = start;
  while (index < source.length) {
    const ch = source[index];
    if (ch === " " || ch === "	" || ch === "\f" || ch === "\v") {
      index++;
      continue;
    }
    if (ch === "/" && source[index + 1] === "*") {
      const end = source.indexOf("*/", index + 2);
      if (end < 0) return -1;
      const nl = source.indexOf("\n", index + 2);
      const cr = source.indexOf("\r", index + 2);
      if (nl >= 0 && nl < end || cr >= 0 && cr < end) return -1;
      index = end + 2;
      continue;
    }
    if (ch === "\n" || ch === "\r") return -1;
    return index;
  }
  return -1;
}
var FOLLOWED_BY_COLON = /(?:\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*:/y;
function hasColonAfter(source, index) {
  FOLLOWED_BY_COLON.lastIndex = index;
  return FOLLOWED_BY_COLON.test(source);
}
function analyzeScript(code) {
  let line = 1;
  let prevChar = "";
  let prevWord = "";
  let prevContinuesExpr = false;
  let hadNewline = true;
  let inVar = false;
  let expectVar = false;
  let varDepth = 0;
  let declaresParams = false;
  let braceDepth = 0;
  const fnDepths = [];
  let fnState = 0;
  let fnParens = 0;
  const templateBraceDepths = [];
  const endVarOnAsi = () => {
    if (inVar && hadNewline && varDepth === 0 && !expectVar && !prevContinuesExpr) inVar = false;
  };
  const scanTemplateText = (start) => {
    let i = start;
    while (i < code.length) {
      const ch = code[i];
      if (ch === "\\") {
        if (code[i + 1] === "\n") line++;
        i += 2;
        continue;
      }
      if (ch === "\n") {
        line++;
        i++;
        continue;
      }
      if (ch === "`") {
        prevChar = "`";
        prevWord = "";
        prevContinuesExpr = false;
        hadNewline = false;
        return i + 1;
      }
      if (ch === "$" && code[i + 1] === "{") {
        templateBraceDepths.push(0);
        prevChar = "{";
        prevWord = "";
        prevContinuesExpr = false;
        hadNewline = false;
        return i + 2;
      }
      i++;
    }
    return i;
  };
  for (let i = 0; i < code.length; ) {
    const ch = code[i];
    if (ch === "\n") {
      line++;
      hadNewline = true;
      i++;
      continue;
    }
    if (ch === " " || ch === "	" || ch === "\r" || ch === "\f" || ch === "\v") {
      i++;
      continue;
    }
    if (ch === "/" && code[i + 1] === "/") {
      i += 2;
      while (i < code.length && code[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && code[i + 1] === "*") {
      i += 2;
      while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) {
        if (code[i] === "\n") {
          line++;
          hadNewline = true;
        }
        i++;
      }
      i = i < code.length ? i + 2 : i;
      continue;
    }
    if (ch === "'" || ch === '"') {
      endVarOnAsi();
      if (fnState === 1 || fnState === 3) fnState = 0;
      const quote = ch;
      i++;
      while (i < code.length) {
        const current = code[i];
        if (current === "\\") {
          if (code[i + 1] === "\n") line++;
          i += 2;
          continue;
        }
        if (current === "\n") line++;
        i++;
        if (current === quote) break;
      }
      prevChar = quote;
      prevWord = "";
      prevContinuesExpr = false;
      hadNewline = false;
      continue;
    }
    if (ch === "`") {
      endVarOnAsi();
      if (fnState === 1 || fnState === 3) fnState = 0;
      i = scanTemplateText(i + 1);
      continue;
    }
    if (ch === "{" && templateBraceDepths.length > 0) {
      templateBraceDepths[templateBraceDepths.length - 1]++;
      prevChar = "{";
      prevWord = "";
      prevContinuesExpr = false;
      hadNewline = false;
      i++;
      continue;
    }
    if (ch === "}" && templateBraceDepths.length > 0) {
      const top = templateBraceDepths[templateBraceDepths.length - 1];
      if (top === 0) {
        templateBraceDepths.pop();
        i = scanTemplateText(i + 1);
        continue;
      }
      templateBraceDepths[templateBraceDepths.length - 1] = top - 1;
      prevChar = "}";
      prevWord = "";
      prevContinuesExpr = false;
      hadNewline = false;
      i++;
      continue;
    }
    if (ch === "=" && code[i + 1] === ">") {
      return { es6: { token: "=>", line }, declaresParams };
    }
    if ((ch === "+" || ch === "-") && code[i + 1] === ch) {
      endVarOnAsi();
      if (fnState === 1 || fnState === 3) fnState = 0;
      prevChar = ch;
      prevWord = "";
      prevContinuesExpr = false;
      hadNewline = false;
      i += 2;
      continue;
    }
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < code.length && isIdentPart(code[i])) i++;
      const word = code.slice(start, i);
      if ((word === "let" || word === "const") && prevChar !== ".") {
        const atBoundary = prevChar === "" || prevChar === ";" || prevChar === "{" || prevChar === "}" || prevChar === "(" || prevChar === ")" || prevChar === ":" || ES6_DECLARATION_BOUNDARY_WORDS.has(prevWord) || hadNewline && !prevContinuesExpr && !ES6_NON_DECLARATION_PREV_WORDS.has(prevWord);
        const nextIndex = i < code.length ? nextSameLineToken(code, i) : -1;
        const nextChar = nextIndex >= 0 ? code[nextIndex] : "";
        if (atBoundary && nextIndex >= i) {
          if (nextIndex > i && isIdentStart(nextChar)) {
            let end = nextIndex + 1;
            while (end < code.length && isIdentPart(code[end])) end++;
            const nextWord = code.slice(nextIndex, end);
            if (!ES6_KEYWORDS_NOT_BINDING.has(nextWord)) {
              return { es6: { token: word, line }, declaresParams };
            }
          } else if (nextChar === "{") {
            return { es6: { token: word, line }, declaresParams };
          } else if (nextIndex > i && nextChar === "[") {
            const inside = nextSameLineToken(code, nextIndex + 1);
            const insideChar = inside >= 0 ? code[inside] : "";
            if (isIdentStart(insideChar) || insideChar === "{" || insideChar === "[" || insideChar === "," || insideChar === ".") {
              return { es6: { token: word, line }, declaresParams };
            }
          }
        }
      }
      if (word === "function" && prevChar !== "." && !hasColonAfter(code, i)) fnState = 1;
      else if (fnState === 3) fnState = 0;
      if (!fnDepths.length) {
        if (word === "var" && prevChar !== "." && !hasColonAfter(code, i)) {
          inVar = true;
          expectVar = true;
          varDepth = 0;
        } else if (inVar) {
          if (varDepth === 0 && expectVar) {
            if (word === "PARAMS") declaresParams = true;
            expectVar = false;
          } else if (varDepth === 0 && word === "in") inVar = false;
          else endVarOnAsi();
        }
      }
      prevChar = word[word.length - 1];
      prevWord = word;
      prevContinuesExpr = false;
      hadNewline = false;
      continue;
    }
    if (fnState === 1) {
      if (ch === "(") {
        fnState = 2;
        fnParens = 1;
      } else fnState = 0;
    } else if (fnState === 2) {
      if (ch === "(") fnParens++;
      else if (ch === ")" && --fnParens === 0) fnState = 3;
    } else if (fnState === 3 && ch !== "{") fnState = 0;
    if (ch === "{") {
      braceDepth++;
      if (fnState === 3) {
        fnDepths.push(braceDepth);
        fnState = 0;
      }
    } else if (ch === "}") {
      if (fnDepths.at(-1) === braceDepth) fnDepths.pop();
      if (braceDepth > 0) braceDepth--;
    }
    if (inVar) {
      if (ch === ";" && varDepth === 0) inVar = expectVar = false;
      else if (ch === "," && varDepth === 0) expectVar = true;
      else if (ch === "(" || ch === "[" || ch === "{") {
        endVarOnAsi();
        if (inVar) varDepth++;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        if (varDepth > 0) varDepth--;
        else inVar = expectVar = false;
      } else if (!EXPR_CONTINUATION_CHARS.has(ch) && ch !== "." && ch !== ":") endVarOnAsi();
    }
    prevChar = ch;
    prevWord = "";
    prevContinuesExpr = EXPR_CONTINUATION_CHARS.has(ch);
    hadNewline = false;
    i++;
  }
  return { declaresParams };
}
function prepareScript(value, params) {
  const source = requiredString(value, "code");
  const scan = analyzeScript(source);
  if (scan.es6) {
    const what = scan.es6.token === "=>" ? "стрелочная функция (=>)" : `объявление ${scan.es6.token}`;
    throw new HcmError(
      "SCRIPT_FAILED",
      `В коде SP-XML Script на строке ${scan.es6.line} использована неподдерживаемая конструкция ES6: ${what}.`,
      "Код не отправлялся на сервер: данные не менялись. В SP-XML Script для переменных используется var, вместо стрелочных функций — именованные функции function name(…) { … } или циклы for.",
      { line: scan.es6.line, token: scan.es6.token },
      "not_sent"
    );
  }
  const prefix = params === void 0 ? scan.declaresParams ? "" : "var PARAMS = {}; " : `var PARAMS = ParseJson(DecodeCharset(Base64Decode("${Buffer.from(paramsJson(params)).toString("base64")}"), "utf-8")); `;
  const code = prefix + source;
  const marker = `hcm_inline_${randomUUID2().replaceAll("-", "")}`;
  const xml = `<remote_collection SPXML-FORM="${FORM}" SPXML-FORM-ELEM="remote_collection"><code>${marker}</code><name>${marker}</name><use_cache>0</use_cache><script>${escapeXml(code)}</script></remote_collection>`;
  return { request: { target: TARGET, args: [{ lexicalValue: { xml } }] }, executionId: marker };
}
var ID = /^(?:0x[0-9a-f]{1,16}|\d{1,20})$/i;
var THREAD_ID = /^-?\d{1,20}$/;
var ROLE_UID = /^[^\s\u0000-\u001f\u007f]{0,128}$/;
var AGENT_RUN = `var doc = OpenDoc(UrlFromDocID(Int(PARAMS.id)));
if (doc.TopElem.Name != 'server_agent') throw 'Объект с этим ID — не агент сервера (server_agent).';
var from = StrXmlDate(Date());
var targetId = doc.TopElem.id + '';
var running = false;
if (!PARAMS.allowConcurrent) {
  var q = tools.spxml_unibridge.Object.provider.PeekMessagesFromQueue('ag_running');
  if (q != undefined) {
    var item;
    for (item in q) {
      if (item + '' == targetId) { running = true; break; }
    }
  }
}
if (running) {
  var info = tools.spxml_unibridge.Object.provider.GetUserData('ag_info_' + targetId);
  var runningInfo = '';
  if (info != undefined) runningInfo = info + '';
  RESULT = [{ started: false, alreadyRunning: true, runningInfo: runningInfo, from: from, to: StrXmlDate(Date()) }];
} else {
  doc.TopElem.obj.Clear();
  var started = doc.TopElem.run_agent(PARAMS.objectId, PARAMS.objectIds, Date(), false);
  var threadId = '';
  var codeType = '';
  var roleUID = '';
  var hasRoleUID = false;
  try { codeType = doc.TopElem.exec_code.code_type + ''; } catch (e) {}
  if (started) {
    try { threadId = doc.TopElem.obj.Object.UniqueThreadId + ''; } catch (e) {}
    try {
      roleUID = tools.get_object_assembly('DatexCore').CallClassStaticMethod('Datex.Core.StaticPrime', 'GetRoleUID', []) + '';
      hasRoleUID = true;
    } catch (e) {}
    doc.Save();
  }
  RESULT = [{ started: started, alreadyRunning: false, threadId: threadId, codeType: codeType, roleUID: roleUID, hasRoleUID: hasRoleUID, from: from, to: StrXmlDate(Date()) }];
}`;
var formatAgentTime = (value) => String(value ?? "").slice(0, 19);
function parseAgentId(value, path) {
  if (typeof value !== "string" || !ID.test(value) || BigInt(value) > 0xffffffffffffffffn)
    throw new HcmError("INVALID_ARGUMENT", `${path}: нужен ID строкой, 0x… или десятичный.`);
  return BigInt(value).toString();
}
function parseAgentThreadId(value, path = "threadId") {
  if (typeof value !== "string" || !THREAD_ID.test(value))
    throw new HcmError("INVALID_ARGUMENT", `${path}: нужен ID потока агента десятичной строкой.`);
  return value;
}
function parseAgentRoleUID(value, path = "roleUID") {
  if (typeof value !== "string" || !ROLE_UID.test(value))
    throw new HcmError(
      "INVALID_ARGUMENT",
      `${path}: нужен идентификатор роли сервера без пробелов (до 128 знаков).`
    );
  return value;
}
function parseAgentWaitTimeout(value) {
  if (value === void 0) return DEFAULT_AGENT_WAIT_TIMEOUT_MS;
  if (typeof value !== "number" || !Number.isInteger(value) || value < MIN_AGENT_WAIT_TIMEOUT_MS || value > MAX_AGENT_WAIT_TIMEOUT_MS) {
    throw new HcmError(
      "INVALID_ARGUMENT",
      `waitTimeoutMs: нужно целое число от ${MIN_AGENT_WAIT_TIMEOUT_MS} до ${MAX_AGENT_WAIT_TIMEOUT_MS}.`
    );
  }
  return value;
}
function agentRun(args) {
  const list2 = args.objectIds ?? [];
  if (!Array.isArray(list2) || list2.length > 1e3)
    throw new HcmError("INVALID_ARGUMENT", "objectIds: нужен список до 1000 ID.");
  const wait = args.wait !== false;
  if (!wait && args.waitTimeoutMs !== void 0) {
    throw new HcmError(
      "INVALID_ARGUMENT",
      "waitTimeoutMs нельзя задавать при wait: false.",
      "Убрать waitTimeoutMs или включить ожидание (wait: true)."
    );
  }
  const waitTimeoutMs = parseAgentWaitTimeout(args.waitTimeoutMs);
  return {
    code: AGENT_RUN,
    params: {
      id: parseAgentId(args.id, "id"),
      objectId: args.objectId === void 0 ? null : parseAgentId(args.objectId, "objectId"),
      objectIds: list2.map((item, index) => parseAgentId(item, `objectIds[${index}]`)).join(";"),
      allowConcurrent: args.allowConcurrent === true
    },
    wait,
    waitTimeoutMs
  };
}
function mapAgentListStatus(raw) {
  if (raw === 1 || raw === "1") return "running";
  if (raw === 2 || raw === "2") return "finished";
  if (raw === 3 || raw === "3") return "cancelled";
  return void 0;
}
function quoteAgentListIntegerIds(json) {
  return json.replace(
    /("(?:\\.|[^"\\])*")(\s*:\s*)(-?(?:0|[1-9]\d*))(?=\s*[,}\]])|("(?:\\.|[^"\\])*")/g,
    (match, key, colon, digits) => key === '"UniqueId"' || key === '"id"' ? `${key}${colon}"${digits}"` : match
  );
}
function parseAgentListJson(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  let parsed;
  try {
    parsed = JSON.parse(quoteAgentListIntegerIds(trimmed));
  } catch {
    throw new HcmError(
      "AGENT_STATUS_RESPONSE",
      "Сервер вернул список запусков агентов в неверном формате JSON."
    );
  }
  if (!Array.isArray(parsed)) {
    throw new HcmError(
      "AGENT_STATUS_RESPONSE",
      "Сервер вернул список запусков агентов в неожиданном виде: это не массив."
    );
  }
  const byThread = /* @__PURE__ */ new Map();
  for (let index = 0; index < parsed.length; index++) {
    const entry = parsed[index];
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
    const obj = entry;
    const status = mapAgentListStatus(obj.status);
    const threadId = typeof obj.UniqueId === "string" || typeof obj.UniqueId === "number" ? String(obj.UniqueId).trim() : "";
    if (!status || !threadId) continue;
    const startedAt = formatAgentTime(obj.started);
    const finishedRaw = typeof obj.finished === "string" && obj.finished.trim() !== "" ? formatAgentTime(obj.finished) : void 0;
    const record2 = {
      id: typeof obj.id === "string" || typeof obj.id === "number" ? String(obj.id) : "",
      code: typeof obj.code === "string" ? obj.code : "",
      name: typeof obj.name === "string" ? obj.name : "",
      status,
      threadId,
      ...typeof obj.roleUID === "string" ? { roleUID: obj.roleUID } : {},
      startedAt,
      ...finishedRaw ? { finishedAt: finishedRaw } : {}
    };
    const existing = byThread.get(threadId);
    if (!existing || existing.record.status === "running" && record2.status !== "running") {
      byThread.set(threadId, { record: record2, order: index });
    }
  }
  const entries = [...byThread.values()];
  entries.sort((left, right) => {
    const leftRunning = left.record.status === "running" ? 0 : 1;
    const rightRunning = right.record.status === "running" ? 0 : 1;
    if (leftRunning !== rightRunning) return leftRunning - rightRunning;
    const leftTime = left.record.finishedAt ?? left.record.startedAt;
    const rightTime = right.record.finishedAt ?? right.record.startedAt;
    if (leftTime !== rightTime) return rightTime.localeCompare(leftTime);
    return right.order - left.order;
  });
  return entries.map((entry) => entry.record);
}
function decodeAgentListResponse(response) {
  const decoded = rpcValue(response);
  if (decoded === null || typeof decoded !== "object" || !("value" in decoded)) {
    throw new HcmError(
      "AGENT_STATUS_RESPONSE",
      "Сервер вернул список запусков агентов в неожиданном виде."
    );
  }
  const value = decoded.value;
  if (value === null || value === "") return [];
  if (typeof value !== "string") {
    throw new HcmError(
      "AGENT_STATUS_RESPONSE",
      "Сервер вернул список запусков агентов не строкой JSON."
    );
  }
  return parseAgentListJson(value);
}
function filterAgentRuns(records, options) {
  const filtered = records.filter((record2) => {
    if (options.id !== void 0 && record2.id !== options.id) return false;
    if (options.threadId !== void 0 && record2.threadId !== options.threadId) return false;
    if (options.status !== void 0 && record2.status !== options.status) return false;
    return true;
  });
  const limit = options.limit ?? DEFAULT_AGENT_STATUS_LIMIT;
  return {
    runs: filtered.slice(0, limit),
    total: filtered.length
  };
}
function isAgentLaunchIdle(data2) {
  const row = data2.result[0];
  if (row === null || typeof row !== "object" || Array.isArray(row)) return false;
  return row.started === "0";
}
function parseAgentLaunch(data2) {
  const raw = data2.result[0];
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new HcmError(
      "SCRIPT_RESPONSE",
      "Сервер вернул ответ запуска агента в неожиданном виде.",
      "Запрос уже отправлен на сервер: проверить состояние запусков через agents.status, прежде чем повторять."
    );
  }
  const row = raw;
  const startedAt = formatAgentTime(row.from);
  const finishedAt = formatAgentTime(row.to);
  if (row.started === "0" && row.alreadyRunning === "1") {
    let runningRecord;
    if (typeof row.runningInfo === "string" && row.runningInfo.trim() !== "") {
      try {
        runningRecord = parseAgentListJson(`[${row.runningInfo}]`)[0];
      } catch {
      }
    }
    return {
      kind: "already_running",
      startedAt,
      ...runningRecord ? { runningRecord } : {}
    };
  }
  if (row.started === "0") {
    return { kind: "refused", startedAt, finishedAt };
  }
  if (row.started !== "1") {
    throw new HcmError(
      "SCRIPT_RESPONSE",
      "Сервер вернул ответ запуска агента без признака started.",
      "Запрос уже отправлен на сервер: проверить состояние запусков через agents.status, прежде чем повторять."
    );
  }
  const rawThreadId = typeof row.threadId === "string" ? row.threadId.trim() : "";
  const threadId = THREAD_ID.test(rawThreadId) ? rawThreadId : "";
  const codeType = typeof row.codeType === "string" ? row.codeType.trim().toLowerCase() : "";
  const roleUID = typeof row.roleUID === "string" && (row.hasRoleUID === "1" || row.hasRoleUID === void 0 && Object.hasOwn(row, "roleUID")) ? row.roleUID.trim() : void 0;
  return {
    kind: "started",
    threadId,
    codeType,
    ...roleUID !== void 0 ? { roleUID } : {},
    startedAt
  };
}
function couldBeEvictedFromFinished(records, startedAt) {
  let finishedCount = 0;
  let oldestFinishedTime;
  for (const record2 of records) {
    if (record2.status === "running") continue;
    finishedCount++;
    const time = record2.finishedAt ?? record2.startedAt;
    if (time && (oldestFinishedTime === void 0 || time < oldestFinishedTime)) {
      oldestFinishedTime = time;
    }
  }
  if (finishedCount < AGENT_FINISHED_CAPACITY) return false;
  if (!startedAt || !oldestFinishedTime) return true;
  return oldestFinishedTime >= startedAt;
}
async function waitForAgentThread(readList, options) {
  const clock = agentWaitClock;
  const deadline = clock.now() + options.timeoutMs;
  let attempt = 0;
  let anyPollSucceeded = false;
  let seenRunning = false;
  let evictedSince;
  let lastRoleUID = options.initialRoleUID;
  let lastStartedAt = options.initialStartedAt;
  const meta = () => ({
    ...lastRoleUID !== void 0 ? { roleUID: lastRoleUID } : {},
    ...lastStartedAt ? { startedAt: lastStartedAt } : {}
  });
  const finishOnDeadline = () => options.mode === "status" && anyPollSucceeded && !seenRunning ? { kind: "missing", ...meta() } : { kind: "timeout", ...meta() };
  for (; ; ) {
    const remainingBeforePoll = deadline - clock.now();
    if (remainingBeforePoll <= 0 && attempt > 0) {
      return finishOnDeadline();
    }
    const pollBudget = Math.max(1, remainingBeforePoll);
    const pollController = new AbortController();
    const timerController = new AbortController();
    let timedOut = false;
    let records;
    try {
      const timeoutPromise = clock.sleep(pollBudget, timerController.signal).then(() => {
        if (!timerController.signal.aborted) {
          timedOut = true;
          pollController.abort();
        }
        return null;
      });
      const readPromise = readList(pollController.signal).then((value) => {
        timerController.abort();
        return value;
      });
      readPromise.catch(() => void 0);
      const winner = await Promise.race([readPromise, timeoutPromise]);
      if (timedOut || winner === null || clock.now() > deadline) {
        return finishOnDeadline();
      }
      records = winner;
      anyPollSucceeded = true;
    } finally {
      timerController.abort();
    }
    const match = records.find((item) => item.threadId === options.threadId);
    if (match) {
      if (match.roleUID !== void 0) lastRoleUID = match.roleUID;
      if (match.startedAt) lastStartedAt = match.startedAt;
      if (match.status === "finished" || match.status === "cancelled") {
        return { kind: "done", record: match };
      }
      seenRunning = true;
      evictedSince = void 0;
    } else if (seenRunning && couldBeEvictedFromFinished(records, lastStartedAt)) {
      const current = clock.now();
      evictedSince ??= current;
      if (current - evictedSince >= AGENT_MISSING_GRACE_MS) {
        return { kind: "missing", ...meta() };
      }
    } else {
      evictedSince = void 0;
    }
    const remaining = deadline - clock.now();
    if (remaining <= 0) {
      return finishOnDeadline();
    }
    const step = AGENT_POLL_DELAYS_MS[Math.min(attempt, AGENT_POLL_DELAYS_MS.length - 1)];
    attempt++;
    let delay = Math.min(step, remaining);
    if (evictedSince !== void 0) {
      const graceRemaining = Math.max(0, AGENT_MISSING_GRACE_MS - (clock.now() - evictedSince));
      if (graceRemaining === 0) {
        return { kind: "missing", ...meta() };
      }
      delay = Math.min(delay, graceRemaining);
    }
    await clock.sleep(delay, currentRequestSignal());
  }
}
function agentRunHint(kind, threadId) {
  switch (kind) {
    case "running":
      return "Агент сервера запущен в отдельном потоке. Проверить состояние — agents.status, остановить — agents.cancel. Строки запуска — лог agent, alert и ошибки кода — лог xhttp после startedAt.";
    case "finished":
      return "Код агента отработал до конца или до ошибки: ошибку сервер пишет только в лог. Строки запуска — лог agent, alert и ошибки кода — лог xhttp, между startedAt и finishedAt.";
    case "cancelled":
      return "Агент сервера остановлен. Уже сделанные изменения не откатываются. Строки запуска — лог agent, alert и ошибки кода — лог xhttp, между startedAt и finishedAt.";
    case "unknown_cs":
      return "Агент сервера на C# запущен, но сервер не публикует его состояние в списке запусков. Результат и ошибки искать в логах agent и xhttp после startedAt.";
    case "unknown_missing":
      return "Агент сервера запущен, но запись о потоке не найдена среди выполняющихся и последних 100 завершённых. Проверить логи agent и xhttp после startedAt.";
    case "already_running":
      return threadId ? `Агент сервера уже выполняется (поток ${threadId}). Проверить состояние — agents.status, остановить — agents.cancel, запустить параллельно — allowConcurrent: true.` : "Агент сервера уже выполняется. Проверить состояние — agents.status, запустить параллельно — allowConcurrent: true.";
    case "refused":
      return "Сервер агента не запустил; причину он пишет в лог agent.";
  }
}
function scriptFailureAdvice(reason) {
  if (/^Unknown object property:\s*length\b/im.test(reason)) {
    return 'У результата XQuery нет свойства length (использовать ArrayCount). Имена полей и методов формы показывает schema.get (include:["methods"]), функции библиотек — rpc.list и rpc.describe; не подбирать их повторными запусками.';
  }
  if (/^(?:Unknown object property|Unknown method|Unknown member)\b/im.test(reason)) {
    return 'Имена полей и методов формы показывает schema.get (include:["methods"]), функции библиотек и их код — rpc.list и rpc.describe; не подбирать их повторными запусками.';
  }
  if (/^(?:let|const)\s+not defined\b/im.test(reason)) {
    return "В SP-XML Script используется var; let, const и стрелочные функции (=>) не поддерживаются.";
  }
  if (/^JavaScript syntax error\./im.test(reason)) {
    return "Проверить строку ошибки и предыдущую: в SP-XML Script нужны именованные функции function name(…), не поддерживаются шаблонные строки и тернарный оператор внутри литерала объекта; также проверить незакрытые скобки или кавычки. Многострочный код лучше передавать файлом или через stdin.";
  }
  if (/^Property is read-only\b/im.test(reason)) {
    return "Поле только для чтения: сверить computed:true в schema.get и менять исходные поля.";
  }
  if (/^Variable\s+.+\s+already declared\b/im.test(reason)) {
    return "В SP-XML Script повторное var в цикле или блоке даёт ошибку: объявить переменную один раз до цикла или блока.";
  }
  if (/^[A-Za-z_$][\w$]*\(\)\s+not defined\b/im.test(reason)) {
    return "Проверить имя и код функции библиотеки через rpc.list и rpc.describe; не подбирать имена повторными запусками.";
  }
  if (/^Result is not an array\b/im.test(reason)) {
    return "Нужно присвоить RESULT массив (например, RESULT = []), даже когда возвращать нечего.";
  }
  if (/(?:XQuery\s*\(|Неизвестная ошибка[\s\S]*XQuery)/i.test(reason)) {
    return "Проверить имена каталога и полей через schema.types и schema.get или выполнить поиск через runtime.query.";
  }
  return "";
}
function scriptResult(response, executionId) {
  const decoded = decodeRpcValue(findXmlNode(response, "Result"));
  if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded))
    throw new HcmError(
      "SCRIPT_RESPONSE",
      "Сервер вернул результат кода в неожиданном виде: это не объект."
    );
  const value = decoded;
  if (typeof value.error !== "string" || !/^\d+$/.test(value.error))
    throw new HcmError(
      "SCRIPT_RESPONSE",
      "Сервер вернул результат кода без числового кода ошибки."
    );
  if (value.error !== "0") {
    const reason = (typeof value.error_text === "string" ? value.error_text : "").split(/\r?\n/).map((line) => line.trim()).filter(
      (line) => line !== "" && !line.startsWith("Error evaluating collection") && !line.includes("wtv_remote_collection.xmd")
    ).join("\n");
    const unread = /^JavaScript syntax error\.\nUnknown source,\s+line \d+$/.test(reason);
    const where = reason === "" ? "" : "Сообщение сервера — в details.scriptError.";
    const advice = scriptFailureAdvice(reason);
    const outcome = unread ? "Код не разобран и не выполнялся: данные не менялись." : "Код выполнялся до ошибки. Если он только читал, его можно повторить после исправления; если менял данные — сначала проверить их.";
    throw new HcmError(
      "SCRIPT_FAILED",
      "Сервер сообщил об ошибке в коде SP-XML Script.",
      [where, advice, outcome].filter(Boolean).join(" "),
      reason === "" ? void 0 : { scriptError: reason },
      unread ? "not_sent" : "indeterminate"
    );
  }
  if (!Array.isArray(value.result))
    throw new HcmError(
      "SCRIPT_RESPONSE",
      "RESULT — не массив.",
      "Нужно присвоить RESULT массив, даже когда возвращать нечего: RESULT = [];"
    );
  if (!Array.isArray(value.columns) || value.data === null || typeof value.data !== "object" || Array.isArray(value.data))
    throw new HcmError(
      "SCRIPT_RESPONSE",
      "Сервер вернул результат кода не полностью: нет columns или data."
    );
  const total = value.total;
  const serverTicks = value.ticks;
  if (typeof total !== "string" || typeof serverTicks !== "string" || !/^\d+$/.test(total) || !/^\d+$/.test(serverTicks))
    throw new HcmError(
      "SCRIPT_RESPONSE",
      "Сервер вернул результат кода с неверными счётчиками total или ticks."
    );
  const data2 = value.data;
  const allEmptyObjects = value.result.length > 0 && value.result.every(
    (item) => item !== null && typeof item === "object" && !Array.isArray(item) && Object.keys(item).length === 0
  );
  return {
    result: value.result,
    ...value.columns.length ? { columns: value.columns } : {},
    ...Object.keys(data2).length ? { data: data2 } : {},
    ...allEmptyObjects ? {
      notes: [
        "Все элементы результата — пустые объекты {}: так бывает, когда значения приведены через String() или переданы как Date/XmElem и молча отброшены сервером. Использовать x + '' и StrDate(d)."
      ]
    } : {},
    executionId
  };
}

// src/files.ts
function fileContent(content, encoding) {
  const binary = () => ({ base64: content.toString("base64"), bytes: content.length });
  if (encoding === "base64") return binary();
  let text4;
  try {
    text4 = new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    return binary();
  }
  return /[\u0000-\u0008\u000b\u000e-\u001f]/.test(text4) ? binary() : { text: text4, bytes: content.length };
}
var FILE_EXISTS_TARGET = "tools.file_url_exists_server";
var FILE_EXISTS_URL_MAX_LENGTH = 256;
function fileExistsUrl(value) {
  const invalid = () => new HcmError(
    "INVALID_ARGUMENT",
    "url: нужен адрес x-local://… не длиннее 256 знаков.",
    "Адрес вида x-local://папка/путь: без имени пользователя и пароля, порта, знаков ? и #, обратной косой черты и управляющих символов."
  );
  if (typeof value !== "string" || value.length > FILE_EXISTS_URL_MAX_LENGTH || !value.startsWith("x-local://") || /[\\?#\u0000-\u001f\u007f]/u.test(value))
    throw invalid();
  const authority = value.slice("x-local://".length).split("/", 1)[0];
  if (!authority || /[\s@:\\]/u.test(authority)) throw invalid();
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit >= 55296 && unit <= 56319) {
      const next = value.charCodeAt(++index);
      if (!(next >= 56320 && next <= 57343)) throw invalid();
    } else if (unit >= 56320 && unit <= 57343) throw invalid();
    else if (unit === 65534 || unit === 65535) throw invalid();
  }
  return value;
}
function fileFolders(info) {
  const data2 = /* @__PURE__ */ new Set();
  const design = /* @__PURE__ */ new Set();
  const database2 = /* @__PURE__ */ new Set();
  const entries = Array.isArray(info?.config_entries) ? info.config_entries : [];
  for (const entry of entries) {
    if (typeof entry?.value !== "string" || !entry.value) continue;
    if (entry.name === "DATA-DB") data2.add(entry.value);
    else if (entry.name === "DESIGN-DB") design.add(entry.value);
    else if (entry.name === "DB-STORE-HOOK") database2.add(entry.value.trim().split(/\s/, 1)[0]);
  }
  if (!data2.size && !design.size) return void 0;
  return {
    data: [...data2],
    code: [...design].filter((name2) => !data2.has(name2)),
    database: [...database2]
  };
}
function fileTarget(value, listing = false) {
  const text4 = listing && typeof value === "string" ? value.replace(/\/$/, "") : value;
  const [folder2 = "", ...path] = typeof text4 === "string" ? text4.slice(10).split("/") : [];
  const plain = (part) => !/^[. ]*$|%(?:2e|2f|5c|[01][0-9a-f]|7f)/i.test(part);
  if (typeof text4 !== "string" || !text4.startsWith("x-local://") || /[\\?#\p{Cc}\p{Cs}]/u.test(text4) || !/^[\w-]+$/.test(folder2) || !(listing || path.length) || !path.every(plain))
    throw new HcmError(
      "INVALID_ARGUMENT",
      listing ? "url: нужен адрес x-local://папка или x-local://папка/путь." : "url: нужен адрес x-local://папка/путь.",
      `${listing ? "Без" : "Путь не пустой, без"} частей из одних точек и пробелов, без %2e, %2f, %5c, знаков \\ ? #. Например, x-local://share/report.txt.`
    );
  return { url: text4, folder: folder2 };
}
function isDocumentUrl(url) {
  return /^x-local:\/\/[^/]+\/objects\//.test(url) && parsePhysicalDocumentId(url) !== void 0;
}
var DOCUMENT_REFUSALS = {
  delete: [
    "Адрес — документ объекта: files.delete его не удаляет.",
    "Объект удаляет objects.delete: он сверяет каталог. Удаление по адресу положило бы объект в корзину сервера в обход этой проверки."
  ],
  write: [
    "Адрес — документ объекта: files.write его не записывает.",
    "Поля объекта правит objects.patch, документ целиком — native.lds.putDoc. Запись по адресу меняет документ, но не строку каталога."
  ]
};
function assertNotDocument(url, action) {
  if (isDocumentUrl(url)) throw new HcmError("FILE_IS_DOCUMENT", ...DOCUMENT_REFUSALS[action]);
}
function folderKind(folders, folder2) {
  if (!folders) return void 0;
  if (folders.data.includes(folder2)) return "data";
  if (folders.code.includes(folder2)) return "code";
  throw new HcmError(
    "FOLDER_NOT_WRITABLE",
    `Папка ${folder2} не принимает файлы.`,
    `Папки данных: ${folders.data.join(", ")}. Папки кода (нужны права write и execute): ${folders.code.join(", ")}.`
  );
}
var UPLOAD_BLOCK_BYTES = 1e7;
var WRITE_INTERRUPTED = {
  message: "Запись прервалась: файл на сервере может быть пустым или недописанным. Запись можно повторить целиком."
};
var READ_BACK_FAILED = {
  message: "Файл записан, но прочитать его для сверки не удалось.",
  hint: "Содержимое на сервере не проверено: сравнить через files.read; запись можно повторить целиком."
};
var WRITE_MISMATCH_HINT = "Файл записывается целиком: запись можно повторить; если расхождение повторяется — сервер портит файл при записи, проверить через files.read.";
async function writeSource(args) {
  const { text: text4, base64, file } = args;
  if ([text4, base64, file].filter((value) => value !== void 0).length !== 1)
    throw new HcmError("INVALID_ARGUMENT", "Нужно ровно одно из text, base64 и file.");
  if (typeof file === "string") return diskSource(file);
  const bytes = typeof text4 === "string" && !new RegExp("\\p{Cs}", "u").test(text4) ? Buffer.from(text4) : typeof base64 === "string" ? Buffer.from(base64, "base64") : void 0;
  if (!bytes || base64 !== void 0 && bytes.toString("base64") !== base64)
    throw new HcmError(
      "INVALID_ARGUMENT",
      "text — без непарных суррогатов, base64 — без переводов строк."
    );
  return {
    bytes: bytes.length,
    async *blocks() {
      for (let start = 0; start < bytes.length; start += UPLOAD_BLOCK_BYTES)
        yield bytes.subarray(start, start + UPLOAD_BLOCK_BYTES);
    },
    close: async () => void 0
  };
}
function localPathError(message) {
  return new HcmError(
    "INVALID_ARGUMENT",
    `file: ${message}`,
    "Путь — на компьютере, где работает клиент; у MCP-сервера — там, где он запущен."
  );
}
async function diskSource(path) {
  if (!isAbsolute2(path) || path.includes("\0")) throw localPathError("нужен полный путь к файлу.");
  let handle;
  try {
    handle = await open2(path, "r");
  } catch {
    throw localPathError("файл не открывается для чтения.");
  }
  const info = await handle.stat().catch(() => void 0);
  if (!info?.isFile()) {
    await handle.close();
    throw localPathError("по этому пути не файл.");
  }
  const size = info.size;
  return {
    bytes: size,
    // Ровно столько байт, сколько названо в начале записи. Один буфер на все блоки: прошлый блок
    // к этому времени уже отправлен.
    async *blocks() {
      const block = Buffer.allocUnsafe(Math.min(UPLOAD_BLOCK_BYTES, size));
      for (let position = 0; position < size; ) {
        const length = Math.min(block.length, size - position);
        for (let filled = 0; filled < length; ) {
          const { bytesRead } = await handle.read(
            block,
            filled,
            length - filled,
            position + filled
          );
          if (!bytesRead)
            throw new HcmError("INVALID_ARGUMENT", "file: файл стал короче, пока шла запись.");
          filled += bytesRead;
        }
        yield block.subarray(0, length);
        position += length;
      }
    },
    close: () => handle.close()
  };
}
async function collect(body, limit) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of body) {
    bytes += chunk.length;
    if (bytes > limit)
      throw new HcmError(
        "FILE_TOO_LARGE",
        `Файл больше предела ответа подключения maxResponseBytes (${limit} байт).`,
        "Файл любого размера сохраняет на диск files.read с file."
      );
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes);
}
function uploadAnswer(response, type) {
  try {
    const { rpc } = strictResponse(response);
    const value = rpc.lexicalValue;
    if (!isType(rpc.valueType, type) || typeof value !== "string" || !(type === "string" ? value : value === "1"))
      throw new Error();
    return value;
  } catch {
    throw new HcmError("FILE_WRITE_RESPONSE", "Сервер ответил на запись файла в неожиданном виде.");
  }
}
function codeDelete(url) {
  return prepareScript(
    `if (IsDirectory(PARAMS.url)) RESULT = ['directory'];
else if (!UrlExists(PARAMS.url)) RESULT = ['absent'];
else { DeleteUrl(PARAMS.url); if (UrlExists(PARAMS.url)) RESULT = ['remains']; else RESULT = ['deleted']; }`,
    { url }
  );
}
function fileRemains() {
  return new HcmError(
    "READ_BACK_MISMATCH",
    "Сервер ответил на удаление без ошибки, но файл или папка по адресу остались.",
    "Адрес нужно проверить через files.exists перед повтором."
  );
}
function codeDeleteRefusal(data2) {
  if (data2.result[0] === "directory")
    return new HcmError("FILE_IS_FOLDER", "Адрес — папка: в папке кода удаляется только файл.");
  if (data2.result[0] === "absent")
    return new HcmError("FILE_NOT_FOUND", "По адресу нет файла.", "Адрес проверяет files.exists.");
  return void 0;
}
function codeList(url, db) {
  return prepareScript(
    `var rows = [];
var item = '';
var folder = false;
var dir = false;
var prefix = PARAMS.url + '/';
var cut = StrOptSubStrPos(prefix, '[');
var provider = undefined;
var urls = undefined;
var name = '';
var slash = undefined;
var seen = {};
try { dir = IsDirectory(PARAMS.url); } catch (e) { dir = false; }
if (PARAMS.db) {
  provider = tools.spxml_unibridge.Object.provider;
  urls = provider.GetUrlsByPattern(cut == undefined ? prefix : StrLeftRange(prefix, cut));
  while (urls.GetNext()) {
    item = urls.GetValue();
    if (!StrBegins(item, prefix, true)) { continue; }
    name = StrRightRangePos(item, StrLen(prefix));
    slash = StrOptSubStrPos(name, '/');
    folder = slash != undefined;
    if (folder) { name = StrLeftRange(name, slash); }
    if ((name == '') || seen.HasProperty('/' + name)) { continue; }
    seen.SetProperty('/' + name, true);
    rows.push({ u: prefix + name, f: folder, b: (folder ? 0 : provider.FetchUrlAttribute(item, 'Length')) });
  }
}
if (dir) { for (item in ReadDirectory(PARAMS.url)) { folder = IsDirectory(item); rows.push({ u: item, f: folder, b: folder ? 0 : UrlFileSize(item) }); } }
RESULT = (dir || (ArrayCount(rows) > 0)) ? rows : ['none'];`,
    { url, db }
  );
}
function fileList(data2, folder2, search = "") {
  if (data2.result[0] === "none")
    throw new HcmError(
      "FOLDER_NOT_FOUND",
      "По адресу нет папки.",
      "Список показывает только папку; файл читает files.read, адрес проверяет files.exists."
    );
  const rows = /* @__PURE__ */ new Map();
  for (const row of data2.result) {
    const name2 = typeof row?.u === "string" && row.u.startsWith(`${folder2}/`) ? row.u.slice(folder2.length + 1).replace(/\/$/, "") : "";
    const bytes = Number(row?.b);
    if (!name2 || /[/\\]/.test(name2) || row.f !== "1" && !Number.isFinite(bytes))
      throw new HcmError("SCRIPT_RESPONSE", "Сервер вернул список папки в неожиданном виде.");
    if (!rows.has(name2)) rows.set(name2, row.f === "1" ? { name: name2, folder: true } : { name: name2, bytes });
  }
  const part = search.toLowerCase();
  const items = [...rows.values()].filter((item) => item.name.toLowerCase().includes(part));
  items.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { items, total: items.length };
}
function parseFileExists(response) {
  try {
    const { rpc, result } = strictResponse(response);
    exactKeys(result, ["@_VALUE-TYPE", "#text"]);
    if (!isType(rpc.valueType, "bool") || !isType(result["@_VALUE-TYPE"], "bool") || result["#text"] !== "0" && result["#text"] !== "1" || rpc.lexicalValue !== result["#text"])
      throw new Error();
    return freezeRegistry({
      exists: result["#text"] === "1"
    });
  } catch {
    throw new HcmError(
      "FILE_EXISTS_RESPONSE",
      "Сервер ответил на проверку файла в неожиданном виде.",
      "Ожидается значение Bool 0 или 1 от функции tools.file_url_exists_server. Её ответ как есть покажет rpc.call."
    );
  }
}
var ServerFiles = class {
  constructor(server, config) {
    this.server = server;
    this.config = config;
  }
  async exists(args) {
    return parseFileExists(
      await this.server.read("native.rpc.call", {
        target: FILE_EXISTS_TARGET,
        args: [rpcArgument(fileExistsUrl(args.url))]
      })
    );
  }
  /** Без file файл собирается в память в пределах maxResponseBytes; с file идёт на диск без предела. */
  async read(args) {
    const url = requiredString(args.url, "url");
    const { encoding, file, overwrite } = args;
    if (file === void 0) {
      if (overwrite === true)
        throw new HcmError("INVALID_ARGUMENT", "overwrite действует только вместе с file.");
      const limit = this.config.maxResponseBytes;
      return fileContent(
        await this.load(url, (body) => collect(body, limit)),
        encoding
      );
    }
    if (encoding !== void 0)
      throw new HcmError(
        "INVALID_ARGUMENT",
        "encoding не нужен вместе с file: файл сохраняется байт в байт."
      );
    const path = requiredString(file, "file");
    if (!isAbsolute2(path)) throw localPathError("нужен полный путь к файлу.");
    const bytes = await saveLocalFile(
      path,
      overwrite === true,
      (handle) => this.load(url, (body) => writeFile(handle, body)),
      "file"
    );
    return { bytes, file: resolve3(path) };
  }
  /** Файл сервера потоком байт: read читает тело ответа, пока запрос занимает подключение. */
  load(url, read) {
    return this.server.stream("native.lds.loadUrl", { url, useBinaryResponse: true }, read);
  }
  async list(args, call) {
    const target2 = fileTarget(args.url, true);
    const search = args.search === void 0 ? "" : requiredString(args.search, "search");
    const database2 = (await this.folders())?.database.includes(target2.folder) === true;
    const data2 = await this.server.runCode(
      codeList(target2.url, database2),
      call.outcome,
      (answer) => answer.result[0] === "none"
    );
    return fileList(data2, target2.url, search);
  }
  /**
   * Путь настольной админки, одинаковый для всех папок: начало записи делает файл пустым, блоки
   * ложатся по месту, затем файл читается назад и сверяется по размеру и SHA256.
   */
  async write(args, call) {
    const target2 = fileTarget(args.url);
    assertNotDocument(target2.url, "write");
    const source = await writeSource(args);
    try {
      const kind = folderKind(await this.folders(), target2.folder);
      if (kind !== "data" && !this.config.permissions.execute)
        throw new HcmError(
          "EXECUTE_DISABLED",
          kind === "code" ? `Папка ${target2.folder} — папка кода: файл в ней — код сервера, поэтому запись требует ещё права execute.` : "Сервер не сообщил, какие папки — папки кода, поэтому запись требует ещё права execute.",
          permissionHint(this.config, "execute")
        );
      const upload = (method, ...values) => this.server.call(
        "native.rpc.call",
        { target: `tools.upload_${method}`, args: values.map(rpcArgument) },
        call.outcome
      );
      call.afterSend = WRITE_INTERRUPTED;
      const id = uploadAnswer(await upload("begin", target2.url, source.bytes), "string");
      const sent = createHash2("sha256");
      let bytes = 0;
      for await (const block of source.blocks()) {
        sent.update(block);
        const end = bytes + block.length;
        uploadAnswer(await upload("range", id, bytes, end, block.toString("base64")), "bool");
        bytes = end;
      }
      uploadAnswer(await upload("end", id), "bool");
      call.afterSend = READ_BACK_FAILED;
      const read = await this.readBack(target2.url);
      delete call.afterSend;
      if (read.bytes !== bytes || !read.digest.equals(sent.digest()))
        throw new HcmError(
          "READ_BACK_MISMATCH",
          read.bytes !== bytes ? `Файл на сервере после записи отличается от отправленного: ${read.bytes} байт вместо ${bytes}.` : "Файл на сервере после записи того же размера, что отправленный, но с другим содержимым.",
          WRITE_MISMATCH_HINT
        );
      return { bytes, mutationOutcome: "confirmed" };
    } finally {
      await source.close();
    }
  }
  /** Размер и SHA256 файла на сервере: файл читается потоком и в памяти не собирается. */
  readBack(url) {
    return this.load(url, async (body) => {
      const hash2 = createHash2("sha256");
      let bytes = 0;
      for await (const chunk of body) {
        hash2.update(chunk);
        bytes += chunk.length;
      }
      return { bytes, digest: hash2.digest() };
    });
  }
  async delete(args, call) {
    const target2 = fileTarget(args.url);
    assertNotDocument(target2.url, "delete");
    const folders = await this.folders();
    if (folderKind(folders, target2.folder) === "code") {
      if (!this.config.permissions.execute)
        throw new HcmError(
          "EXECUTE_DISABLED",
          `Папка ${target2.folder} на этом сервере принимает удаление только кодом на сервере: нужно ещё право execute.`,
          permissionHint(this.config, "execute")
        );
      const data2 = await this.server.runCode(
        codeDelete(target2.url),
        call.outcome,
        (answer) => !!codeDeleteRefusal(answer)
      );
      const refusal = codeDeleteRefusal(data2);
      if (refusal) throw refusal;
      if (data2.result[0] === "remains") throw fileRemains();
      return { deleted: true, mutationOutcome: "confirmed" };
    }
    const database2 = folders?.database.includes(target2.folder) === true;
    const checkable = target2.url.length <= FILE_EXISTS_URL_MAX_LENGTH;
    if (database2 && !checkable)
      throw new HcmError(
        "INVALID_ARGUMENT",
        `url: в папке ${target2.folder} адрес для удаления — не длиннее 256 знаков.`,
        "Удаление в папке, которую сервер хранит в базе данных, проверяется по адресу, а проверка принимает до 256 знаков."
      );
    const present = async () => (await this.exists({ url: target2.url })).exists;
    if (checkable && !await present())
      throw new HcmError(
        "FILE_NOT_FOUND",
        database2 ? "По адресу нет файла." : "По адресу нет файла или папки.",
        database2 ? `Папку ${target2.folder} сервер хранит в базе данных: вложенных папок в ней нет, файлы удаляются по одному. Список показывает files.list.` : "Адрес проверяет files.exists."
      );
    await this.server.call("native.lds.deleteUrl", { url: target2.url }, call.outcome);
    if (checkable && await present())
      throw database2 ? new HcmError(
        "FILE_NOT_DELETABLE",
        "Файл или папка остались на диске сервера: с диска сервер по адресу ничего не удаляет.",
        `Папку ${target2.folder} сервер хранит в базе данных и по адресу удаляет только то, что лежит в базе. Если у файла была копия в базе, теперь сервер отдаёт файл с диска: содержимое могло стать прежним, проверить через files.read. С диска файлы и папки удаляют на самом сервере.`
      ) : fileRemains();
    return { deleted: true, mutationOutcome: "confirmed" };
  }
  /** Сбой чтения сведений о приложении означает, что сервер не дал списков папок. */
  async folders() {
    return fileFolders(await this.server.applicationInfo().catch(() => void 0));
  }
};

// src/operations/files.ts
var fileOperations = [
  operation({
    id: "files.exists",
    effect: "read",
    description: "Есть ли файл или папка по адресу x-local://…. Ответ ничего не говорит о содержимом, размере и правах на чтение. Адрес — до 256 знаков.",
    inputSchema: schema(
      {
        url: {
          type: "string",
          minLength: 1,
          maxLength: FILE_EXISTS_URL_MAX_LENGTH,
          pattern: "^x-local://"
        }
      },
      ["url"]
    ),
    summary: "Есть ли файл или папка по адресу.",
    run: (context, args) => context.files.exists(args)
  }),
  operation({
    id: "files.read",
    effect: "read",
    writesLocalDisk: (args, inBatch) => {
      if (inBatch && isStepReference(args)) return true;
      if (args === null || typeof args !== "object" || Array.isArray(args)) return false;
      if (!Object.hasOwn(args, "file")) return false;
      const file = args.file;
      return typeof file === "string" || inBatch && isStepReference(file);
    },
    description: 'Прочитать файл по адресу сервера: text, если содержимое — текст в UTF-8, иначе base64. encoding:"base64" отдаёт base64 и для текста. file — полный путь на этом компьютере: файл любого размера сохраняется туда байт в байт (право write сервера не нужно; в MCP вызывается через hcm_api_write), overwrite заменяет существующий. Документы объектов читает objects.get.',
    inputSchema: schema(
      {
        url: string,
        encoding: { type: "string", enum: ["base64"] },
        file: string,
        overwrite: boolean
      },
      ["url"]
    ),
    summary: "Прочитать файл: текст в UTF-8 или base64; с file — сохранить на этот компьютер.",
    usualCause: "по этому адресу ничего нет",
    // Содержимое сохраняется всегда: results.export пишет его в файл. Ответ о файле на диске — нет.
    reply: { store: (data2) => data2.file === void 0 },
    run: (context, args) => context.files.read(args)
  }),
  operation({
    id: "files.list",
    effect: "execute",
    description: "Один уровень папки x-local://папка или x-local://папка/путь: items — файлы с размером (bytes) и вложенные папки (folder:true), по имени. search оставляет имена с этой частью, регистр не важен. Список даёт код на сервере: нужно право execute.",
    inputSchema: schema({ url: string, search: string }, ["url"]),
    summary: "Показать один уровень папки: файлы с размером и вложенные папки.",
    run: (context, args, call) => context.files.list(args, call)
  }),
  operation({
    id: "files.write",
    effect: "write",
    description: "Записать файл любого размера по адресу x-local://…: text — текст (пишется в UTF-8), base64 — двоичные данные, file — полный путь к файлу на этом компьютере, без передачи данных в вызове. Файл заменяется целиком, вложенные папки сервер создаёт сам. confirmed — файл прочитан назад и совпал с отправленным. Папке кода (wt, wtv, custom…) нужно ещё право execute: файл в ней — код сервера. Какие папки принимают запись, показывает server.info.",
    inputSchema: schema({ url: string, text: string, base64: string, file: string }, ["url"]),
    summary: "Записать файл: text, base64 или file с этого компьютера; после записи файл сверяется.",
    run: (context, args, call) => context.files.write(args, call)
  }),
  operation({
    id: "files.delete",
    effect: "write",
    description: "Удалить файл по адресу x-local://…. В папке данных так же удаляется пустая папка; в папке кода — только файл, и нужно ещё право execute.",
    inputSchema: schema({ url: string }, ["url"]),
    summary: "Удалить файл (в папке данных — и пустую папку).",
    usualCause: "в папке есть файлы; если сервер не сообщил, какие папки принимают запись, это может быть папка кода, где файл удаляет код на сервере",
    run: (context, args, call) => context.files.delete(args, call)
  })
];

// src/log-output.ts
function summary(file) {
  return {
    name: file.name,
    type: file.type,
    sizeBytes: Number(file.sizeBytes),
    ...file.dateHint === void 0 ? {} : { date: file.dateHint }
  };
}
function logEntry(event) {
  return {
    sequence: event.sequence,
    ...event.time === void 0 ? {} : { time: event.time },
    ...event.context === void 0 ? {} : { context: event.context },
    level: event.level,
    text: [event.message, ...event.text.split("\n").slice(1)].join("\n"),
    ...event.partialBeginning ? { partialBeginning: true } : {}
  };
}
function logFiles(data2) {
  return {
    files: data2.files.map(summary),
    total: data2.total,
    ...data2.nextOffset === void 0 ? {} : { nextOffset: data2.nextOffset }
  };
}
function logText(data2) {
  return {
    file: data2.file.name,
    text: data2.text,
    sizeBytes: Number(data2.sizeBytesAfter),
    tailOnly: data2.truncated,
    fingerprint: data2.fingerprint
  };
}
function fitting(entries, budgetBytes, fromEnd) {
  let bytes = 0;
  let count = 0;
  for (let index = 0; index < entries.length; index++) {
    const item = entries[fromEnd ? entries.length - 1 - index : index];
    bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (bytes > budgetBytes && count > 0) break;
    count++;
  }
  return count;
}
function logMatches(data2, budgetBytes) {
  const events = data2.events.map(logEntry);
  const kept = fitting(events, budgetBytes, false);
  const offset = (data2.nextOffset ?? data2.matches) - events.length;
  const nextOffset = kept < events.length ? offset + kept : data2.nextOffset;
  return {
    file: data2.file.name,
    events: events.slice(0, kept),
    totalEvents: data2.totalEvents,
    matches: data2.matches,
    fingerprint: data2.fingerprint,
    tailOnly: data2.truncated,
    ...nextOffset === void 0 ? {} : { nextOffset },
    ...kept < events.length ? { cutBySize: true } : {}
  };
}
function logNews(data2, first, budgetBytes) {
  const all = data2.events.map(logEntry);
  const recent = first ? all.slice(-10) : all;
  const events = recent.slice(recent.length - fitting(recent, budgetBytes, true));
  const omitted = first ? 0 : all.length - events.length;
  return {
    file: data2.file.name,
    events,
    ...omitted ? { omitted } : {},
    cursor: data2.cursor,
    changed: data2.changed,
    gapPossible: data2.gapPossible,
    windowTruncated: data2.windowTruncated,
    ...data2.resetReason === void 0 ? {} : { resetReason: data2.resetReason }
  };
}

// src/logs.ts
import { createHash as createHash3 } from "node:crypto";
var LogReadUnavailableError = class extends HcmError {
  constructor() {
    super(
      "LOG_READ_UNAVAILABLE",
      "Сервер не отдал текст лога и со второй попытки. Несколько секунд после каждой записанной строки он держит файл лога занятым.",
      "Повторить через несколько секунд. На нагруженном сервере лог за сегодня может не читаться вовсе; логи за прошлые даты читаются в любое время."
    );
  }
};
var LEVELS = ["normal", "debug", "info", "warning", "error", "critical"];
var hash = (text4) => createHash3("sha256").update(text4).digest("hex");
function text3(value, label, optional = false) {
  if (typeof value === "string") return value;
  if (value !== null && typeof value === "object" && "#text" in value && typeof value["#text"] === "string")
    return value["#text"];
  if (optional && value === void 0) return "";
  throw new HcmError("LOG_REPORT_INVALID", `Отчёт сервера о логах: не читается ${label}.`);
}
function date(value, label) {
  if (value === void 0) return void 0;
  const source = requiredString(value, label);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(source) || Number.isNaN(Date.parse(`${source}T00:00:00Z`)) || (/* @__PURE__ */ new Date(`${source}T00:00:00Z`)).toISOString().slice(0, 10) !== source)
    throw new HcmError("INVALID_LOG_DATE", `${label}: нужна дата в виде ГГГГ-ММ-ДД.`);
  return source;
}
var INVALID_LOG_FILE_HINT = "Передать имя файла .log (или x-local://Logs/имя.log) либо имя типа лога без даты (например xhttp) из logs.list.";
function isLogTypeName(value) {
  return value.length > 0 && value.length <= 255 && !/[./\\:\u0000-\u001F\u007F]/.test(value) && value.trim().length > 0;
}
function parseLogTarget(value) {
  const source = requiredString(value, "file");
  if (isLogTypeName(source)) return { kind: "type", type: source };
  return { kind: "file", name: selectedName(source) };
}
function compareLogFiles(left, right) {
  return (right.dateHint ?? "").localeCompare(left.dateHint ?? "") || left.name.localeCompare(right.name);
}
function filename(value) {
  const source = requiredString(value, "file");
  if (source.length > 255 || /[\\/\u0000-\u001F\u007F]/.test(source) || !/\.log$/i.test(source) || source === "." || source === "..")
    throw new HcmError(
      "INVALID_LOG_FILE",
      "Нужно имя файла .log, его адрес или имя типа лога из logs.list; путь с папками не принимается.",
      INVALID_LOG_FILE_HINT
    );
  return source;
}
function logKind(name2) {
  return name2.replace(/\.log$/i, "").replace(/[_-]?\d{4}-\d{2}-\d{2}.*$/, "") || name2;
}
function decodeFollowCursor(token, expected) {
  try {
    if (token.length > 8192 || !/^[A-Za-z0-9_-]+$/.test(token)) throw new Error();
    const raw = inputObject(JSON.parse(Buffer.from(token, "base64url").toString("utf8")));
    if (raw.version !== 1 || typeof raw.file !== "string" || typeof raw.fingerprint !== "string" || !/^[0-9a-f]{16}$/.test(raw.fingerprint) || typeof raw.sizeBytes !== "string" || !/^\d+$/.test(raw.sizeBytes) || raw.sizeBytes.length > 20 || !Array.isArray(raw.anchors) || raw.anchors.length > 8 || raw.anchors.some((anchor) => typeof anchor !== "string" || !/^[0-9a-f]{16}$/.test(anchor)))
      throw new Error();
    const cursor = raw;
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
function diffEventsAfterCursor(previous, fileName, fingerprintFull, sizeBytes, events) {
  const hashes = events.map((event) => hash(event.text.replace(/\n+$/, "")).slice(0, 16));
  const fingerprint = fingerprintFull.slice(0, 16);
  const size = String(sizeBytes);
  let start = 0;
  let resetReason;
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
    hashes.slice(-8)
  );
  return {
    events: events.slice(start),
    cursor: encodedCursor,
    changed,
    gapPossible: !!resetReason,
    ...resetReason === void 0 ? {} : { resetReason }
  };
}
function sliceEventsAfterCursorToken(cursorToken, fileName, fingerprintFull, sizeBytes, events) {
  if (!canBuildFollowCursor(fileName, fingerprintFull, sizeBytes)) return void 0;
  try {
    const previous = decodeFollowCursor(cursorToken, fileName);
    return diffEventsAfterCursor(previous, fileName, fingerprintFull, sizeBytes, events);
  } catch {
    return void 0;
  }
}
function canBuildFollowCursor(fileName, fingerprint, sizeBytes) {
  const shortFp = fingerprint.slice(0, 16).toLowerCase();
  const size = String(sizeBytes);
  if (!/^[0-9a-f]{16}$/.test(shortFp) || !/^\d+$/.test(size) || size.length > 20) return void 0;
  try {
    return { canonical: canonicalUrl(selectedName(fileName)), shortFp, size };
  } catch {
    return void 0;
  }
}
function buildLogFollowCursorWithAnchors(fileName, fingerprint, sizeBytes, anchors) {
  const meta = canBuildFollowCursor(fileName, fingerprint, sizeBytes);
  if (!meta) return void 0;
  const cursor = {
    version: 1,
    file: meta.canonical,
    fingerprint: meta.shortFp,
    sizeBytes: meta.size,
    anchors: [...anchors]
  };
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}
function buildLogFollowCursor(fileName, fingerprint, sizeBytes, events) {
  const anchors = events.slice(-8).map((event) => hash(event.text.replace(/\n+$/, "")).slice(0, 16));
  return buildLogFollowCursorWithAnchors(fileName, fingerprint, sizeBytes, anchors);
}
function canonicalUrl(name2) {
  return `x-local://Logs/${encodeURIComponent(name2)}`;
}
function selectedName(value) {
  const source = requiredString(value, "file");
  if (!source.includes("://")) return filename(source);
  let url;
  let name2;
  try {
    url = new URL(source);
    name2 = decodeURIComponent(url.pathname.slice(1));
  } catch {
    throw new HcmError("INVALID_LOG_FILE", "Адрес лога записан неверно.", INVALID_LOG_FILE_HINT);
  }
  if (url.protocol !== "x-local:" || url.hostname.toLowerCase() !== "logs" || url.username || url.password || url.port || url.search || url.hash)
    throw new HcmError(
      "INVALID_LOG_FILE",
      "Читаются только логи из папки Logs сервера: адрес вида x-local://Logs/имя.log.",
      INVALID_LOG_FILE_HINT
    );
  return filename(name2);
}
function parseLogReport(source) {
  const parsed = parseXml(source);
  if (Object.keys(parsed).length !== 1 || !Object.hasOwn(parsed, "data"))
    throw new HcmError("LOG_REPORT_INVALID", "Сервер вернул отчёт о логах в неожиданном виде.");
  const data2 = parsed.data;
  if (data2 === "") return [];
  const container = inputObject(data2, "отчёт о логах").rs;
  if (container === void 0 || container === "") return [];
  const raw = inputObject(container, "строки отчёта о логах").r;
  const rows = raw === void 0 ? [] : Array.isArray(raw) ? raw : [raw];
  if (rows.length > 1e4)
    throw new HcmError("LOG_REPORT_TOO_LARGE", "В отчёте сервера о логах больше 10000 строк.");
  const names = /* @__PURE__ */ new Set();
  return rows.map((value) => {
    const rawCells = inputObject(
      inputObject(value, "строка отчёта о логах").cs,
      "ячейки строки отчёта о логах"
    ).c;
    if (!Array.isArray(rawCells) || rawCells.length < 7)
      throw new HcmError(
        "LOG_REPORT_INVALID",
        "В строке отчёта сервера о логах меньше семи ячеек."
      );
    const cells = rawCells.map(
      (cell) => cell === "" ? {} : inputObject(cell, "ячейка отчёта о логах")
    );
    const name2 = filename(text3(cells[2].t, "имя файла"));
    const reportedUrl = text3(cells[6].t, "адрес файла");
    if (selectedName(reportedUrl) !== name2)
      throw new HcmError(
        "LOG_REPORT_INVALID",
        "В отчёте сервера о логах адрес файла не совпадает с его именем."
      );
    if (names.has(name2))
      throw new HcmError("LOG_REPORT_INVALID", "В отчёте сервера о логах имя файла повторяется.");
    names.add(name2);
    const sizeBytes = text3(cells[3].r ?? cells[3].t, "размер файла");
    if (!/^\d{1,20}$/.test(sizeBytes) || BigInt(sizeBytes) > 0xffffffffffffffffn)
      throw new HcmError(
        "LOG_REPORT_INVALID",
        "В отчёте сервера о логах размер файла — не целое неотрицательное число."
      );
    const dateLabel = text3(cells[1].t, "дата", true);
    const dateFromName = /(?:^|[_-])(\d{4}-\d{2}-\d{2})(?:\D|$)/.exec(name2)?.[1];
    const labelMatch = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(dateLabel);
    const dateHint = dateFromName ?? (labelMatch ? `${labelMatch[3]}-${labelMatch[2]}-${labelMatch[1]}` : void 0);
    const rawDateSeconds = text3(cells[1].r, "дата в секундах", true);
    return {
      name: name2,
      url: canonicalUrl(name2),
      title: text3(cells[0].t, "заголовок", true),
      type: logKind(name2),
      sizeBytes,
      dateLabel,
      ...dateHint === void 0 ? {} : { dateHint },
      ...rawDateSeconds === "" ? {} : { rawDateSeconds },
      redFlag: text3(cells[5].t, "признак redFlag", true) === "true"
    };
  });
}
var ERROR_WORDS = /\b(?:error|exception|failed|denied|invalid)\b|not defined|not found|not allowed|unknown object property|unknown method|unregistered|wrong number of arguments|already declared|(?:^|\s)major:|ошибк|не найден|не удалось|исключени|недопустим|отказано|запрещ[её]н|уже открыт|невозможно/i;
function severity(message) {
  if (/\b(?:critical|fatal)\b|критическ/i.test(message)) return "critical";
  if (ERROR_WORDS.test(message)) return "error";
  if (/\b(?:warning|warn)\b|предупрежд/i.test(message)) return "warning";
  if (/\b(?:debug|trace)\b/i.test(message)) return "debug";
  if (/\b(?:info|information|inform)\b/i.test(message)) return "info";
  return "normal";
}
function parseLogEvents(source, dateHint, partialBeginning = false) {
  const lines = source.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const events = [];
  for (const [index, line] of lines.entries()) {
    const match = /^\s{0,3}((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:[.,]\d+)?)(?:\s+(.*)|$)/.exec(line);
    if (match || !events.length && line !== "") {
      let message = match?.[2] ?? line;
      const context = /^\[([^\]]+)\]\s*/.exec(message);
      if (context) message = message.slice(context[0].length);
      events.push({
        sequence: events.length + 1,
        ...match?.[1] === void 0 ? {} : { time: match[1] },
        ...dateHint === void 0 ? {} : { dateHint },
        ...context?.[1] === void 0 ? {} : { context: context[1] },
        message,
        lines: [line],
        lineStart: index + 1,
        lineEnd: index + 1,
        ...!events.length && partialBeginning ? { partialBeginning: true } : {}
      });
    } else if (events.length) {
      const last = events.at(-1);
      last.lines.push(line);
      last.lineEnd = index + 1;
    }
  }
  return events.map(({ lines: lines2, ...event }) => ({
    ...event,
    level: severity([event.message, ...lines2.slice(1)].join("\n")),
    text: lines2.join("\n")
  }));
}
function rpcString(value) {
  const result = inputObject(value, "ответ функции сервера");
  if (result.valueType !== "string" || typeof result.lexicalValue !== "string")
    throw new HcmError("LOG_RESPONSE_INVALID", "Функция сервера вернула не строку.");
  return result.lexicalValue;
}
function maxLogTailBytes(maxResponseBytes) {
  return Math.max(1, Math.floor((maxResponseBytes - 512) / 6));
}
var LogReader = class {
  constructor(gateway, options) {
    this.gateway = gateway;
    this.busyMs = options.logBusyMs ?? 5500;
    if (!Number.isSafeInteger(options.maxResponseBytes) || options.maxResponseBytes < 1024)
      throw new HcmError("INVALID_ARGUMENT", "maxResponseBytes: нужно целое число не меньше 1024.");
    this.maxTailBytes = maxLogTailBytes(options.maxResponseBytes);
  }
  maxTailBytes;
  busyMs;
  busyUntil = /* @__PURE__ */ new Map();
  /**
   * Сервер держит файл лога за собой около пяти секунд после записи в него строки
   * (замер на 2025.1.1333 и 2025.2.1535) и всё это время отказывает в чтении. Пауза
   * ведётся отдельно по типу лога, чтобы отказ в xhttp не задерживал чтение других логов.
   */
  serverWroteLog(type = "xhttp") {
    const key = logKind(type);
    this.busyUntil.set(key, Math.max(this.busyUntil.get(key) ?? 0, Date.now() + this.busyMs));
  }
  busyRemaining(type) {
    const key = logKind(type);
    const wait = (this.busyUntil.get(key) ?? 0) - Date.now();
    if (wait <= 0) {
      this.busyUntil.delete(key);
      return 0;
    }
    return wait;
  }
  async whileBusy(type) {
    const wait = this.busyRemaining(type);
    if (wait > 0) await sleepAbortable(wait, currentRequestSignal());
  }
  async allFiles() {
    const params = "<func_params><server_log_report><type_id>all</type_id><show_alert>false</show_alert></server_log_report></func_params>";
    const response = await this.gateway.call("native.rpc.call", {
      target: "tools_report.server_log_report",
      args: [rpcArgument(encodeURIComponent(params))]
    });
    return parseLogReport(rpcString(response));
  }
  async list(input = {}) {
    const start = date(input.startDate, "startDate");
    const end = date(input.endDate, "endDate");
    if (start && end && start > end)
      throw new HcmError("INVALID_LOG_DATE", "startDate позже endDate.");
    const offset = boundedInteger(input.offset, 0, Number.MAX_SAFE_INTEGER, "offset");
    const limit = boundedInteger(input.limit, 30, 1e3, "limit");
    if (!limit) throw new HcmError("INVALID_ARGUMENT", "limit: нужно число больше нуля.");
    const type = input.type === void 0 ? void 0 : requiredString(input.type, "type");
    const filter = input.nameContains === void 0 ? void 0 : requiredString(input.nameContains, "nameContains").toLowerCase();
    const files = (await this.allFiles()).filter(
      (file) => (!type || file.type === type) && (!filter || file.name.toLowerCase().includes(filter)) && (!start || file.dateHint !== void 0 && file.dateHint >= start) && (!end || file.dateHint !== void 0 && file.dateHint <= end)
    ).sort(compareLogFiles);
    return {
      files: files.slice(offset, offset + limit),
      total: files.length,
      ...offset + limit < files.length ? { nextOffset: offset + limit } : {},
      dateSemantics: "server calendar date; timezone unspecified"
    };
  }
  async read(input) {
    const target2 = parseLogTarget(input.file);
    if (input.full !== void 0 && typeof input.full !== "boolean")
      throw new HcmError("INVALID_ARGUMENT", "full: нужно true или false.");
    if (input.full && input.tailBytes !== void 0)
      throw new HcmError("INVALID_ARGUMENT", "Нужно указать full или tailBytes, но не оба.");
    const tailBytes = boundedInteger(
      input.tailBytes,
      Math.min(524288, this.maxTailBytes),
      this.maxTailBytes,
      "tailBytes"
    );
    if (!tailBytes) throw new HcmError("INVALID_ARGUMENT", "tailBytes: нужно число больше нуля.");
    const refused = (error) => error instanceof WsHcmApiError && error.kind === "soap-fault" && error.status === 500 && error.operation === "CallMethod" && error.requestSent !== false && !isTransportFailure(error);
    const attempt = async (retry, fixedName) => {
      const locate = async (exactName) => {
        const files2 = await this.allFiles();
        const found = exactName !== void 0 ? files2.find((item) => item.name === exactName) : target2.kind === "file" ? files2.find((item) => item.name === target2.name) : files2.filter((item) => item.type === target2.type).sort(compareLogFiles)[0];
        if (!found)
          throw exactName === void 0 && target2.kind === "type" ? new HcmError(
            "LOG_NOT_FOUND",
            `Файлы лога типа «${target2.type}» не найдены.`,
            "Список доступных типов и файлов показывает logs.list."
          ) : new HcmError(
            "LOG_NOT_FOUND",
            "Такого файла нет среди логов сервера.",
            "Имена файлов показывает logs.list. Файлы вне списка логов не читаются."
          );
        return { files: files2, file: found };
      };
      let { files, file: file2 } = await locate(fixedName);
      const isArchived = file2.dateHint !== void 0 && files.some(
        (other) => other.type === file2.type && other.dateHint !== void 0 && other.dateHint > file2.dateHint
      );
      if (!retry && !isArchived && this.busyRemaining(file2.type) > 0) {
        await this.whileBusy(file2.type);
        ({ file: file2 } = await locate(file2.name));
      }
      const sizeBefore2 = BigInt(file2.sizeBytes);
      if (input.full && sizeBefore2 > BigInt(this.maxTailBytes))
        throw new HcmError(
          "LOG_TOO_LARGE",
          "Лог целиком не помещается в предел чтения подключения.",
          "Нужно прочитать конец файла (tailBytes) или увеличить maxResponseBytes подключения."
        );
      const effectiveTailBytes2 = Number(
        input.full || sizeBefore2 < BigInt(tailBytes) ? sizeBefore2 : BigInt(tailBytes)
      );
      try {
        const response2 = await this.gateway.call("native.rpc.call", {
          target: "tools.load_url_data_server",
          args: [rpcArgument(file2.url), rpcArgument(effectiveTailBytes2)]
        });
        return { ok: true, file: file2, sizeBefore: sizeBefore2, effectiveTailBytes: effectiveTailBytes2, response: response2 };
      } catch (error) {
        if (!refused(error)) throw error;
        return { ok: false, refusal: error, fileName: file2.name, fileType: file2.type };
      }
    };
    let read = await attempt(false);
    if (!read.ok) {
      const { refusal: first, fileName, fileType } = read;
      this.serverWroteLog(fileType);
      await this.whileBusy(fileType);
      read = await attempt(true, fileName);
      if (!read.ok) {
        const unavailable = new LogReadUnavailableError();
        for (const error of [first, read.refusal])
          if (error.cleanupError !== void 0) attachCleanupError(unavailable, error.cleanupError);
        throw unavailable;
      }
    }
    const { file, sizeBefore, effectiveTailBytes, response } = read;
    const returned = rpcString(response);
    const notice = /^Показано последние (\d+) байт файла\. Для просмотра всего файла его нужно сохранить\.\r?\n/.exec(
      returned
    );
    if (notice && notice[1] !== String(effectiveTailBytes))
      throw new HcmError(
        "LOG_RESPONSE_INVALID",
        "Сервер сообщил не тот размер прочитанного конца файла, который был запрошен."
      );
    const after = (await this.allFiles()).find((item) => item.name === file.name);
    if (!after || BigInt(after.sizeBytes) < sizeBefore || sizeBefore === 0n && BigInt(after.sizeBytes) !== 0n || input.full && BigInt(after.sizeBytes) !== sizeBefore || (input.full || sizeBefore === 0n) && (file.rawDateSeconds !== after.rawDateSeconds || file.dateHint !== after.dateHint || file.dateLabel !== after.dateLabel) || !notice)
      throw new HcmError(
        "LOG_CHANGED",
        "Лог изменился или исчез, пока читался.",
        "Чтение нужно повторить: прочитанный текст отброшен. Список файлов покажет logs.list."
      );
    const body = returned.slice(notice[0].length);
    if (effectiveTailBytes === 0 && body !== "")
      throw new HcmError("LOG_RESPONSE_INVALID", "Сервер вернул текст, хотя файл лога пуст.");
    return {
      file: after,
      text: body,
      requestedMode: input.full ? "full" : "tail",
      ...input.full ? {} : { requestedTailBytes: tailBytes },
      effectiveTailBytes,
      sizeBytesBefore: file.sizeBytes,
      sizeBytesAfter: after.sizeBytes,
      serverTailNotice: true,
      truncated: sizeBefore > BigInt(effectiveTailBytes) || BigInt(after.sizeBytes) > BigInt(effectiveTailBytes),
      returnedChars: body.length,
      fingerprint: hash(body)
    };
  }
  async search(input) {
    if (input.level !== void 0 && !LEVELS.includes(input.level))
      throw new HcmError(
        "INVALID_LOG_LEVEL",
        "level: нужно одно из normal, debug, info, warning, error, critical."
      );
    const offset = boundedInteger(input.offset, 0, Number.MAX_SAFE_INTEGER, "offset");
    const limit = boundedInteger(input.limit, 100, 1e3, "limit");
    if (!limit) throw new HcmError("INVALID_ARGUMENT", "limit: нужно число больше нуля.");
    const query = input.text === void 0 ? void 0 : requiredString(input.text, "text").toLowerCase();
    const context = input.context === void 0 ? void 0 : requiredString(input.context, "context").toLowerCase();
    const read = await this.read(input);
    if (input.expectedFingerprint !== void 0 && input.expectedFingerprint !== read.fingerprint)
      throw new HcmError(
        "LOG_CHANGED",
        "Лог изменился между страницами поиска.",
        "Поиск нужно начать с первой страницы и дальше передавать fingerprint из нового ответа."
      );
    const all = parseLogEvents(read.text, read.file.dateHint, read.truncated);
    const events = all.filter(
      (event) => (!input.level || event.level === input.level) && (!query || event.text.toLowerCase().includes(query)) && (!context || event.context?.toLowerCase().includes(context))
    );
    if (input.newestFirst === true) events.reverse();
    return {
      file: read.file,
      events: events.slice(offset, offset + limit),
      totalEvents: all.length,
      matches: events.length,
      fingerprint: read.fingerprint,
      truncated: read.truncated,
      ...offset + limit < events.length ? { nextOffset: offset + limit } : {}
    };
  }
  async follow(input) {
    const target2 = parseLogTarget(input.file);
    const previous = input.cursor === void 0 ? void 0 : decodeFollowCursor(input.cursor, target2);
    const read = await this.read(input);
    const events = parseLogEvents(read.text, read.file.dateHint, read.truncated);
    const switchedFile = previous !== void 0 && selectedName(previous.file) !== read.file.name;
    const diff = diffEventsAfterCursor(
      switchedFile ? void 0 : previous,
      read.file.url,
      read.fingerprint,
      read.file.sizeBytes,
      events
    );
    return {
      file: read.file,
      events: diff.events,
      cursor: diff.cursor,
      changed: diff.changed,
      gapPossible: switchedFile || diff.gapPossible,
      windowTruncated: read.truncated,
      ...switchedFile ? { resetReason: "overlap-not-found" } : diff.resetReason === void 0 ? {} : { resetReason: diff.resetReason }
    };
  }
};

// src/operations/logs.ts
var logWindow = { file: string, full: boolean, tailBytes: integer };
var logOperations = [
  operation({
    id: "logs.list",
    effect: "read",
    description: "Логи сервера, сначала свежие. type — имя лога без даты (xhttp, agent…); nameContains, startDate и endDate отбирают по имени и дате сервера. По умолчанию 30 файлов.",
    inputSchema: schema({
      type: string,
      nameContains: string,
      startDate: string,
      endDate: string,
      offset: integer,
      limit: integer
    }),
    run: async (context, args) => logFiles(await context.logs.list(args))
  }),
  operation({
    id: "logs.read",
    effect: "read",
    description: "Текст лога: конец файла (tailBytes) или весь файл (full:true). Пока сервер пишет в файл, он может его не отдать: чтение повторяется один раз, затем ошибка LOG_READ_UNAVAILABLE.",
    inputSchema: schema(logWindow, ["file"]),
    run: async (context, args) => {
      const defaultTailBytes = Math.min(
        context.pageBytes,
        maxLogTailBytes(context.config.maxResponseBytes)
      );
      const input = args.tailBytes === void 0 && args.full !== true ? { ...args, tailBytes: defaultTailBytes } : args;
      return logText(await context.logs.read(input));
    }
  }),
  operation({
    id: "logs.search",
    effect: "read",
    description: "События лога по тексту, уровню или потоку в прочитанной части файла. Многострочное событие возвращается целиком. Уровень определяется по словам в тексте, время — местное время сервера. newestFirst:true отдаёт сначала последние события. cutBySize:true — событий на странице меньше limit, потому что больше не поместилось в ответ; дальше — nextOffset. expectedFingerprint из прошлого ответа защищает следующую страницу от изменившегося файла.",
    inputSchema: schema(
      {
        ...logWindow,
        text: string,
        level: {
          type: "string",
          enum: ["normal", "debug", "info", "warning", "error", "critical"]
        },
        context: string,
        offset: integer,
        limit: integer,
        newestFirst: boolean,
        expectedFingerprint: string
      },
      ["file"]
    ),
    run: async (context, args) => logMatches(await context.logs.search(args), context.pageBytes)
  }),
  operation({
    id: "logs.follow",
    effect: "read",
    description: "Новые события лога с прошлого вызова по cursor. Последнее событие может повториться; gapPossible:true — часть событий могла быть пропущена. После ошибки чтения использовать прежний cursor; другой файл начинать без cursor.",
    inputSchema: schema({ ...logWindow, cursor: string }, ["file"]),
    run: async (context, args) => logNews(
      await context.logs.follow(args),
      args.cursor === void 0,
      context.pageBytes
    )
  })
];

// src/objects.ts
import { randomUUID as randomUUID3 } from "node:crypto";
import { appendFile, mkdir, rename as rename2, stat as stat2 } from "node:fs/promises";
import { join as join2 } from "node:path";

// src/verification.ts
var shown = (value) => value === void 0 ? null : typeof value === "string" ? value.length > 200 ? `${value.slice(0, 200)}…` : value : Array.isArray(value) ? `[список: ${value.length}]` : value !== null && typeof value === "object" ? "{структура}" : value;
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function bool2(value) {
  if (value === true || value === "true" || value === "1" || value === 1) return true;
  if (value === false || value === "false" || value === "0" || value === 0) return false;
  return void 0;
}
var DATE = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::(\d{2})(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:\d{2})?$/;
function serverDate(value) {
  const match = typeof value === "string" ? DATE.exec(value) : null;
  return match ? `${match[1]}T${match[2] ?? "00:00"}:${match[3] ?? "00"}` : void 0;
}
function isServerDate(value) {
  return DATE.test(value);
}
function equivalent(expected, actual, path, fields3, prior, inCollection = false, differences = [], normalizeEol = true) {
  const differ = () => {
    if (differences.length < 5)
      differences.push({ path, requested: shown(expected), actual: shown(actual) });
    return false;
  };
  const field = fields3.get(path.replace(/\[\d+\]/g, ""));
  const child = (key) => prior?.[key];
  const hasAttrs = record(prior) && Object.keys(prior).some((key) => key.startsWith("@_"));
  const text4 = record(prior) && /\S/.test(String(prior["#text"] ?? ""));
  if (!hasAttrs && !text4 && record(prior) && typeof expected === "string" && expected.trim() === "")
    expected = "";
  if (field?.multiple === true && !inCollection) {
    const left = expected === void 0 || expected === "" ? [] : Array.isArray(expected) ? expected : [expected];
    const right = actual === void 0 || actual === "" ? [] : Array.isArray(actual) ? actual : [actual];
    if (left.length !== right.length) return differ();
    return left.every(
      (item, index) => equivalent(
        item,
        right[index],
        `${path}[${index}]`,
        fields3,
        child(index) ?? prior,
        true,
        differences
      )
    );
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || expected.length !== actual.length) return differ();
    return expected.every(
      (item, i) => equivalent(item, actual[i], `${path}[${i}]`, fields3, child(i), false, differences)
    );
  }
  if (record(expected)) {
    const received = !hasAttrs && !text4 && (actual == null || actual === "") ? {} : actual;
    if (!record(received)) return differ();
    return Object.entries(expected).every(
      ([key, value]) => equivalent(value, received[key], `${path}.${key}`, fields3, child(key), false, differences)
    );
  }
  if (expected === void 0 || expected === "" || expected === null)
    return actual === void 0 || actual === "" || actual === null || differ();
  if (actual !== null && typeof actual === "object") return differ();
  if (field?.type === "bool") {
    const expectedBool = bool2(expected);
    if (expectedBool === void 0) return differ();
    const actualBool = bool2(actual);
    if (actualBool !== void 0) return expectedBool === actualBool || differ();
    const defaultBool = bool2(
      typeof field.default === "string" ? field.default.trim().toLowerCase() : field.default
    );
    return expectedBool === false && (actual === void 0 || actual === "" || actual === null) && defaultBool !== true || differ();
  }
  if (field?.type === "integer" && /^(?:-?\d+|0x[0-9a-f]+)$/i.test(String(expected)) && /^(?:-?\d+|0x[0-9a-f]+)$/i.test(String(actual)))
    return BigInt(String(expected)) === BigInt(String(actual)) || differ();
  const date2 = serverDate(expected);
  if (date2 !== void 0 && date2 === serverDate(actual)) return true;
  if (normalizeEol && (field?.type === void 0 || field.type === "" || field.type === "string") && normalizeXmlLineEndings(String(expected)) === normalizeXmlLineEndings(String(actual)))
    return true;
  return String(expected) === String(actual) || differ();
}
function xmlRoot(source) {
  const entry = Object.entries(parseXml(source)).find(
    ([key]) => !key.startsWith("?") && !key.startsWith("#")
  );
  return record(entry?.[1]) ? entry[1] : {};
}
function verifyFields(expected, actual, descriptors, names = Object.keys(expected), original) {
  const reference = original ? xmlRoot(original) : expected;
  const fields3 = /* @__PURE__ */ new Map();
  if (Array.isArray(descriptors)) {
    for (const field of descriptors)
      if (record(field) && typeof field.path === "string") fields3.set(field.path, field);
  }
  const differences = [];
  const mismatches = [...new Set(names)].filter(
    (name2) => !equivalent(expected[name2], actual[name2], name2, fields3, reference[name2], false, differences)
  );
  if (mismatches.length)
    throw new HcmError(
      "READ_BACK_MISMATCH",
      "Документ сохранён, но поля из details.fields не приняли запрошенные значения.",
      "Что не совпало — в details.differences. Остальные поля запроса сохранены: заново объект не создавать. Обычная причина: сервер переписывает значение или внутри структуры нет такого поля; поля показывает schema.get.",
      { fields: mismatches, differences }
    );
}
function verifyRemovals(expected, actual, changes, descriptors) {
  const collect2 = (data2, path, allowNormalizedKey) => {
    let nodes = [data2];
    let fieldPath = "";
    for (const match of patchSegments(path)) {
      fieldPath += `${fieldPath ? "." : ""}${match[1]}`;
      const next = [];
      for (const node of nodes) {
        const value = record(node) ? node[match[1]] : void 0;
        if (match[3] !== void 0) {
          const keyPath = `${fieldPath}.${match[3]}`;
          const field = Array.isArray(descriptors) ? descriptors.find((item) => record(item) && item.path === keyPath) : void 0;
          const items = Array.isArray(value) ? value : value === void 0 ? [] : [value];
          const matchByKey = (normalizeEol) => items.filter(
            (item) => record(item) && equivalent(
              match[4],
              item[match[3]],
              keyPath,
              /* @__PURE__ */ new Map([[keyPath, field]]),
              void 0,
              false,
              [],
              normalizeEol
            )
          );
          const exact = matchByKey(false);
          const chosen = exact.length > 0 || !allowNormalizedKey ? exact : matchByKey(true);
          next.push(...chosen);
        } else if (match[2] !== void 0) {
          const picked = Array.isArray(value) ? value[Number(match[2])] : Number(match[2]) === 0 ? value : void 0;
          if (picked !== void 0) next.push(picked);
        } else if (value !== void 0) {
          next.push(value);
        }
      }
      nodes = next;
      if (nodes.length === 0) break;
    }
    return nodes;
  };
  const nonEmpty = (values) => values.filter((value) => value !== void 0 && value !== "" && value !== null);
  for (const raw of changes) {
    if (!record(raw) || raw.op !== "remove" || typeof raw.path !== "string" || patchSegments(raw.path).at(-1)[2] !== void 0)
      continue;
    if (collect2(expected, raw.path, false).length > 0) continue;
    const exactActual = nonEmpty(collect2(actual, raw.path, false));
    const leftBehind = exactActual.length > 0 || nonEmpty(collect2(actual, raw.path, true)).length > nonEmpty(collect2(expected, raw.path, true)).length;
    if (leftBehind)
      throw new HcmError(
        "READ_BACK_MISMATCH",
        "Поле, которое нужно было удалить, осталось в документе.",
        "До повтора проверить, не задаёт ли форма этому полю значение по умолчанию.",
        { fields: [raw.path] }
      );
  }
}

// src/objects.ts
function isBinary(value) {
  return !!value && typeof value === "object" && "kind" in value && value.kind === "binary" && "bytes" in value && value.bytes instanceof Uint8Array;
}
function documentText(bytes) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new HcmError("INVALID_XML", "XML документа — не текст UTF-8.");
  }
}
async function resolvePatchWithFiles(patch, remove, rawFiles) {
  if (rawFiles === void 0) return patch;
  const entries = Object.entries(inputObject(rawFiles, "patchFiles")).map(([field, file]) => {
    if (!field)
      throw new HcmError(
        "INVALID_ARGUMENT",
        "patchFiles: путь поля не может быть пустым.",
        void 0,
        {
          path: "patchFiles"
        }
      );
    return [field, requiredString(file, `patchFiles.${field}`)];
  });
  if (patch !== void 0 && !Array.isArray(patch)) inputObject(patch, "patch");
  const patchPaths = new Set(
    Array.isArray(patch) ? patch.map(
      (item) => item && typeof item === "object" ? item.path : void 0
    ).filter((path) => typeof path === "string") : patch && typeof patch === "object" ? Object.keys(patch) : []
  );
  const removePaths = new Set(
    Array.isArray(remove) ? remove.filter((item) => typeof item === "string") : []
  );
  for (const [source, set, hint] of [
    ["patch", patchPaths, "Для каждого поля нужно выбрать один источник: patch или patchFiles."],
    [
      "remove",
      removePaths,
      "Поле нельзя одновременно удалять через remove и записывать из файла через patchFiles."
    ]
  ]) {
    const dup = entries.map(([field]) => field).filter((field) => set.has(field));
    if (dup.length)
      throw new HcmError(
        "INVALID_ARGUMENT",
        `Путь задан одновременно в ${source} и patchFiles: ${dup.join(", ")}.`,
        hint,
        {
          fields: dup
        }
      );
  }
  if (!entries.length) return patch;
  const mcp = isMcpLocalFileContext();
  const loadedEntries = [];
  for (const [path, filePath] of entries) {
    loadedEntries.push([path, await readLocalUtf8File(filePath, { mcp, details: { path } })]);
  }
  if (patch === void 0) return Object.fromEntries(loadedEntries);
  if (Array.isArray(patch))
    return [...patch, ...loadedEntries.map(([path, value]) => ({ op: "set", path, value }))];
  return Object.fromEntries([
    ...Object.entries(patch),
    ...loadedEntries
  ]);
}
function patchInput(patch, remove, resave = false) {
  if (remove === void 0) {
    if (patch === void 0) {
      if (resave) return [];
      throw new HcmError(
        "INVALID_ARGUMENT",
        "Нужно указать patch, remove или оба (либо patchFiles)."
      );
    }
    return patch;
  }
  if (!Array.isArray(remove) || remove.some((path) => typeof path !== "string"))
    throw new HcmError("INVALID_ARGUMENT", "remove: нужен список путей.");
  const set = Array.isArray(patch) ? patch : Object.entries(inputObject(patch ?? {}, "patch")).map(([path, value]) => ({
    op: "set",
    path,
    value
  }));
  return [...set, ...remove.map((path) => ({ op: "remove", path }))];
}
var missingLoadErrors = /* @__PURE__ */ new WeakSet();
var missingObjectMetas = /* @__PURE__ */ new WeakSet();
var isMissingLoadError = (error) => typeof error === "object" && error !== null && missingLoadErrors.has(error);
var markMissingObjectMeta = (meta) => void missingObjectMetas.add(meta);
var isMissingObjectMeta = (meta) => missingObjectMetas.has(meta);
var ServerObjects = class {
  constructor(server, schema2, journalFile) {
    this.server = server;
    this.schema = schema2;
    this.journalFile = journalFile;
  }
  /** Один объект по id или url, как отвечает objects.get. */
  async get(args) {
    const loaded = await this.load(args);
    const snapshot = loaded.document.snapshot();
    const data2 = withoutFalseOffset(projectFields(snapshot.data, args.fields));
    const absent = Array.isArray(args.fields) ? args.fields.filter((field) => !Object.hasOwn(data2, field)) : [];
    const shape = absent.length || hasStructure(data2) ? await this.schema.documentShape(snapshot.type, snapshot.formUrl).catch(() => void 0) : void 0;
    const row = await this.catalogRow(snapshot.type, loaded.url, loaded.id, absent);
    const unknownFields = shape?.fields.size ? absent.filter((field) => !shape.fields.has(field) && !row.known.has(field)) : [];
    const emptyFields = shape?.fields.size ? absent.filter(
      (field) => !unknownFields.includes(field) && !Object.hasOwn(row.values, field)
    ) : [];
    return {
      ...loaded.id === void 0 ? {} : { id: loaded.id },
      type: snapshot.type,
      url: loaded.url,
      data: shape ? withRepeated(data2, shape.repeated) : data2,
      ...Object.keys(row.values).length ? { fromCatalog: row.values } : {},
      ...emptyFields.length ? { emptyFields } : {},
      ...unknownFields.length ? { unknownFields } : {},
      fingerprint: snapshot.fingerprint,
      ...snapshot.formUrl === void 0 ? {} : { formUrl: snapshot.formUrl }
    };
  }
  async resolveDbName(dbName2, info) {
    if (dbName2 !== void 0) return validateDbName(requiredString(dbName2, "dbName"), "dbName");
    const appInfo = info ?? await this.server.applicationInfo().catch(() => void 0);
    return typeof appInfo?.default_db_name === "string" && appInfo.default_db_name ? validateDbName(appInfo.default_db_name, "default_db_name") : "wt_data";
  }
  async load(args) {
    const expectedType = args.type === void 0 ? void 0 : identifier(args.type, "type");
    const explicitDb = args.dbName === void 0 ? void 0 : validateDbName(requiredString(args.dbName, "dbName"), "dbName");
    if (args.url !== void 0 && explicitDb !== void 0)
      throw new HcmError(
        "INVALID_ARGUMENT",
        "dbName не задаётся вместе с url: адрес уже называет базу."
      );
    let requested;
    let url;
    if (args.url !== void 0) {
      requested = args.id === void 0 ? void 0 : resolvePhysicalDocumentLocation(requiredString(args.id, "id"));
      url = requiredString(args.url, "url");
      if (requested) {
        const urlId = parsePhysicalDocumentId(url);
        if (urlId !== void 0 && BigInt(resolvePhysicalDocumentLocation(urlId).objectId) !== BigInt(requested.objectId))
          throw new HcmError(
            "TARGET_MISMATCH",
            `Адрес документа — объекта ${urlId}, а не того, что в id.`,
            "Нужно передать id и url одного объекта или что-то одно."
          );
      }
    } else {
      const idLexeme = requiredString(args.id, "id");
      resolvePhysicalDocumentLocation(idLexeme);
      const dbName2 = await this.resolveDbName(explicitDb);
      requested = resolvePhysicalDocumentLocation(idLexeme, dbName2);
      url = requested.url;
    }
    let response;
    try {
      response = await this.server.call("native.lds.loadDoc", {
        url,
        useBinaryResponse: true
      });
    } catch (error) {
      if (error instanceof WsHcmApiError && !loginFailed(error) && error.status === 500 && (error.kind === "soap-fault" || error.kind === "http")) {
        missingLoadErrors.add(error);
      }
      throw error;
    }
    let document;
    try {
      document = XmlDocument.parse(
        isBinary(response) ? documentText(response.bytes) : buildXml(findXmlNode(response, "Data"))
      );
    } catch (error) {
      if (args.url === void 0 || !(error instanceof HcmError)) throw error;
      throw new HcmError(
        error.code,
        error.message,
        "Если по адресу не документ объекта: файл читает files.read, поля формы — schema.get с url."
      );
    }
    const snapshot = document.snapshot();
    const documentId = typeof snapshot.data.id === "string" && snapshot.data.id !== "" ? snapshot.data.id : void 0;
    const id = documentId ?? parsePhysicalDocumentId(url);
    if (requested) {
      if (id === void 0)
        throw new HcmError(
          "TARGET_MISMATCH",
          "В документе нет ID, и адрес его не называет: сверить его с id нечем.",
          "Нужно передать что-то одно: id или url."
        );
      if (BigInt(resolvePhysicalDocumentLocation(id).objectId) !== BigInt(requested.objectId))
        throw new HcmError(
          "TARGET_MISMATCH",
          `${documentId === void 0 ? "Адрес документа" : "Прочитанный документ"} — объекта ${id}, а не того, что в id.`,
          args.url === void 0 ? void 0 : "Нужно передать id и url одного объекта или что-то одно."
        );
    }
    if (expectedType !== void 0 && snapshot.type !== expectedType)
      throw new HcmError(
        "TYPE_MISMATCH",
        `Тип объекта — ${snapshot.type}, а не ${expectedType}.`,
        void 0,
        { actualType: snapshot.type }
      );
    return { document, url, id };
  }
  async journal(entry) {
    const { directory, maxBytes } = this.journalFile;
    const path = join2(directory, "mutations.jsonl");
    await mkdir(directory, { recursive: true });
    if (maxBytes && ((await stat2(path).catch(() => void 0))?.size ?? 0) > maxBytes)
      await rename2(path, join2(directory, "mutations.1.jsonl")).catch(() => {
      });
    await appendFile(path, `${JSON.stringify({ at: (/* @__PURE__ */ new Date()).toISOString(), ...entry })}
`, {
      encoding: "utf8",
      mode: 384
    });
  }
  async resolveCatalog(type, documentUrl) {
    const info = await this.server.applicationInfo();
    let dbName2 = typeof info.default_db_name === "string" ? info.default_db_name : void 0;
    const url = documentUrl ? parseUrl(documentUrl) : null;
    if (url?.protocol === "x-local:") dbName2 = url.hostname;
    const catalogs = serverDatabases(info).find((db) => db.id === dbName2)?.catalogs ?? [];
    const named = (value, objectType, id) => value.object_type === objectType && typeof value.id === "string" && (id === void 0 || value.id === id);
    let matches2 = catalogs.filter((value) => named(value, type));
    if (!matches2.length) matches2 = catalogs.filter((value) => named(value, "", `${type}s`));
    return matches2.length === 1 ? identifier(inputObject(matches2[0]).id, "catalog") : void 0;
  }
  /**
   * Значения названных полей в строке каталога объекта. В `known` — имена, которые являются
   * полями каталога, есть у строки значение для них или нет.
   */
  async catalogRow(type, url, id, names) {
    const none = { values: {}, known: /* @__PURE__ */ new Set() };
    if (!names.length || id === void 0) return none;
    try {
      const catalog = await this.resolveCatalog(type, url);
      if (!catalog) return none;
      const shape = await this.schema.catalogShape({ catalog });
      const known = new Set(names.filter((name2) => shape?.fields.has(name2)));
      if (!known.size) return none;
      const response = await this.server.read("native.lds.xQuery", {
        query: `for $elem in ${catalog} where $elem/id = ${resolvePhysicalDocumentLocation(id).objectId} return $elem`,
        maxCount: 1,
        expectToReadAll: false
      });
      const [item] = queryPage(response, 0, 1, [...known], false).items;
      const values = Object.fromEntries(
        Object.entries(withoutFalseOffset(item ?? {})).filter(
          ([name2]) => known.has(name2)
        )
      );
      return { values, known };
    } catch {
      return none;
    }
  }
  async catalogHasId(catalog, id) {
    const lexicalId = resolvePhysicalDocumentLocation(id).objectId;
    const response = await this.server.read("native.lds.xQuery", {
      query: `for $elem in ${catalog} where $elem/id = ${lexicalId} return $elem`,
      maxCount: 2,
      expectToReadAll: false
    });
    const data2 = cleanXmlValue(findXmlNode(response, "Data"));
    return data2 !== null && typeof data2 === "object" && Object.values(data2).some((value) => Array.isArray(value) ? value.length > 0 : value !== "");
  }
  /**
   * Чего сервер не сохранит, отклоняется до записи: поле, которого нет у типа, выпадает из
   * сохранённого документа, как и значение поля, которое сервер вычисляет сам, а дата, которую
   * сервер не может прочитать, сохраняется другим значением. Ответ — поля, которые сервер
   * заполняет при сохранении сам, с полем, из которого их стоит менять, если оно угадывается.
   */
  async requireFields(type, formUrl, entries, givenShape) {
    const filled = /* @__PURE__ */ new Map();
    const shape = givenShape ?? await this.schema.documentShape(type, formUrl).catch(() => void 0);
    if (!shape) return filled;
    const unknownSet = /* @__PURE__ */ new Set();
    const computedSet = /* @__PURE__ */ new Set();
    const wrongDates = /* @__PURE__ */ new Set();
    const topNames = /* @__PURE__ */ new Set();
    const checkPath = (path) => {
      const parts = path.split(".");
      const top = parts[0];
      topNames.add(top);
      if (shape.fields.size && !shape.partial && !shape.fields.has(top)) {
        unknownSet.add(top);
        return false;
      }
      if (shape.computed?.has(top)) computedSet.add(top);
      for (let i = 1; i < parts.length; i++) {
        const parent = parts.slice(0, i).join(".");
        const current = `${parent}.${parts[i]}`;
        if (shape.parents?.has(parent) && !shape.partial && !shape.types.has(current)) {
          unknownSet.add(current);
          return false;
        }
        if (shape.computed?.has(current)) computedSet.add(current);
      }
      return true;
    };
    const checkValue = (path, value) => {
      if (!checkPath(path)) return;
      if (Array.isArray(value)) {
        for (const item of value) checkValue(path, item);
        return;
      }
      if (shape.types.get(path) === "date") {
        if (value !== null && value !== void 0 && value !== "" && (typeof value !== "string" || !isServerDate(value)))
          wrongDates.add(path);
        return;
      }
      if (value !== null && typeof value === "object") {
        for (const [childKey, childValue] of Object.entries(value))
          checkValue(`${path}.${childKey}`, childValue);
      }
    };
    for (const entry of entries) {
      if (entry.keys) for (const key of entry.keys) checkValue(key.path, key.value);
      checkValue(entry.path, entry.value);
    }
    const unknown = [...unknownSet];
    if (unknown.length) {
      const topUnknown = unknown.filter((name2) => !name2.includes("."));
      const rows = topUnknown.length ? await this.schema.catalogShape({ type }).catch(() => void 0) : void 0;
      const rowOnly = topUnknown.filter((name2) => rows?.fields.has(name2));
      const near = [];
      for (const name2 of unknown) {
        const dot = name2.lastIndexOf(".");
        if (dot === -1) {
          for (const field of shape.fields)
            if (!shape.computed?.has(field) && isSimilarName(field, name2)) near.push(field);
        } else {
          const parent = name2.slice(0, dot);
          const leaf = name2.slice(dot + 1);
          const prefix = `${parent}.`;
          for (const candidate of shape.types.keys())
            if (!shape.computed?.has(candidate) && candidate.startsWith(prefix) && !candidate.slice(prefix.length).includes(".") && isSimilarName(candidate.slice(prefix.length), leaf))
              near.push(candidate);
        }
      }
      throw new HcmError(
        "UNKNOWN_FIELD",
        `У типа ${type} нет поля: ${unknown.join(", ")}.`,
        `${rowOnly.length ? `${rowOnly.join(", ")}: есть только в строке каталога, в документ не пишется. ` : ""}${similarHint(near)}Поля типа показывает schema.get.`,
        { fields: unknown }
      );
    }
    const computed = [...computedSet];
    if (computed.length)
      throw new HcmError(
        "INVALID_ARGUMENT",
        `${computed.join(", ")}: значение вычисляет сервер, записать его нельзя.`,
        "Менять нужно поля, из которых сервер его складывает. Вычисляемые поля в schema.get помечены computed:true.",
        { fields: computed }
      );
    const wrong = [...wrongDates];
    if (wrong.length)
      throw new HcmError(
        "INVALID_ARGUMENT",
        `${wrong.join(", ")}: дата записана не так, как её читает сервер.`,
        'Писать нужно "2026-12-05" или "2026-12-05T09:30:00". Время — местное время сервера: смещение в значении сервер не учитывает.',
        { fields: wrong }
      );
    for (const name2 of [...topNames].filter((name3) => shape.serverFilled?.has(name3))) {
      const source = name2.replace(/_name$/, "_id");
      const usable = source !== name2 && shape.fields.has(source) && !shape.serverFilled?.has(source);
      filled.set(name2, usable ? source : void 0);
    }
    return filled;
  }
  async create(args, out) {
    const type = identifier(args.type, "type");
    const data2 = inputObject(args.data, "data");
    if (data2.id !== void 0)
      throw new HcmError(
        "IMMUTABLE_ID",
        "ID новому объекту выдаёт сервер: нужно убрать id из data."
      );
    if (!Object.keys(data2).length)
      throw new HcmError(
        "INVALID_ARGUMENT",
        "data: нет ни одного поля.",
        "Нужно передать поля нового объекта, например {name: '…'}; значения по умолчанию сервер подставит сам."
      );
    XmlDocument.create(type, data2).snapshot();
    if (args.formUrl === void 0) await this.schema.requireType(type);
    const formUrl = args.formUrl === void 0 ? await this.schema.typeFormUrl(type) : requiredString(args.formUrl, "formUrl");
    const form = await this.schema.documentForm(formUrl);
    if (!Array.isArray(form.roots) || !form.roots.includes(type))
      throw new HcmError("FORM_TYPE_MISMATCH", "В форме нет запрошенного типа объекта.");
    const filled = await this.requireFields(
      type,
      formUrl,
      Object.entries(data2).map(([path, value]) => ({ path, value }))
    );
    const info = await this.server.applicationInfo().catch(() => void 0);
    const dbName2 = await this.resolveDbName(args.dbName, info);
    const databases = serverDatabases(info ?? {}).map((db) => db.id);
    if (databases.length && !databases.includes(dbName2))
      throw new HcmError(
        "INVALID_ARGUMENT",
        `dbName: базы ${dbName2} на сервере нет.`,
        `Базы сервера: ${databases.join(", ")}.`
      );
    if (args.preview === true)
      return {
        preview: true,
        type,
        formUrl,
        dbName: dbName2,
        ...filled.size ? { serverFilled: [...filled.keys()] } : {}
      };
    const mutationId = randomUUID3();
    out.note({ mutationId });
    await this.journal({ mutationId, operation: "objects.create", stage: "allocating", type });
    const allocated = await this.server.call(
      "native.lds.getNewObjectId",
      { dbName: dbName2 },
      new WriteOutcome()
    );
    const location = resolvePhysicalDocumentLocation(
      scalar(findXmlNode(allocated, "ObjectID"), "ObjectID"),
      dbName2
    );
    out.note({ objectId: location.objectId, url: location.url });
    const snapshot = XmlDocument.create(
      type,
      { id: location.objectId, ...data2 },
      formUrl
    ).snapshot();
    await this.journal({
      mutationId,
      operation: "objects.create",
      stage: "prepared",
      objectId: location.objectId
    });
    await this.server.call(
      "native.lds.putDoc",
      { url: location.url, data: snapshot.xml, writeDocInfo: true, neverSaved: true },
      out
    );
    const loaded = await this.load({ url: location.url, type });
    const result = loaded.document.snapshot();
    if (BigInt(requiredString(loaded.id, "ID при проверочном чтении")) !== BigInt(location.objectId))
      throw new HcmError(
        "READ_BACK_MISMATCH",
        "При проверочном чтении ID созданного объекта не совпал с выданным.",
        void 0,
        { mutationId }
      );
    verifyFields(snapshot.data, result.data, form.fields, Object.keys(data2));
    await this.journal({
      mutationId,
      operation: "objects.create",
      stage: "verified",
      objectId: location.objectId
    });
    return {
      id: location.objectId,
      url: location.url,
      type,
      fingerprint: result.fingerprint,
      mutationId,
      mutationOutcome: "confirmed"
    };
  }
  async patch(args, out) {
    const patchArg = await resolvePatchWithFiles(args.patch, args.remove, args.patchFiles);
    const operations2 = patchInput(patchArg, args.remove, args.resave === true);
    const loaded = await this.load(args);
    const schemaReadsBefore = this.schema.serverReads;
    const { type, formUrl } = loaded.document.form();
    const shape = await this.schema.documentShape(type, formUrl);
    const changes = loaded.document.patch(operations2, shape.types.size ? shape.types : void 0);
    if (args.expectedFingerprint !== void 0 && args.expectedFingerprint !== changes.before.fingerprint)
      throw new HcmError(
        "CONFLICT",
        "Объект изменился после чтения: его fingerprint не равен expectedFingerprint.",
        "Прочитать объект заново и составить изменение по его текущему состоянию."
      );
    const writtenEntries = changes.written.map(({ path, value }) => {
      const segments = patchSegments(path);
      const keys = [];
      for (let i = 0; i < segments.length; i++) {
        const key = segments[i][3];
        if (key !== void 0)
          keys.push({
            path: `${segments.slice(0, i + 1).map((part) => part[1]).join(".")}.${key}`,
            value: segments[i][4]
          });
      }
      return { path: segments.map((part) => part[1]).join("."), value, keys };
    });
    const filled = await this.requireFields(
      changes.before.type,
      changes.before.formUrl,
      writtenEntries,
      shape
    );
    const noop = changes.before.fingerprint === changes.after.fingerprint;
    if (args.preview === true || noop && args.resave !== true)
      return {
        preview: args.preview === true,
        noop: noop && args.resave !== true,
        changes: changes.changes,
        fingerprint: changes.before.fingerprint,
        ...filled.size ? { serverFilled: [...filled.keys()] } : {}
      };
    const form = await this.schema.documentForm(
      changes.before.formUrl ?? await this.schema.typeFormUrl(changes.before.type)
    );
    if (this.schema.serverReads !== schemaReadsBefore) {
      const current = await this.load({ url: loaded.url });
      if (current.document.snapshot().fingerprint !== changes.before.fingerprint)
        throw new HcmError(
          "CONFLICT",
          "Объект изменился, пока готовилась запись.",
          "Прочитать объект заново и составить изменение по его текущему состоянию."
        );
    }
    const branches = changes.changes.map((change) => patchSegments(change.path)[0][1]);
    const mutationId = randomUUID3();
    await this.journal({
      mutationId,
      operation: "objects.patch",
      stage: "prepared",
      fingerprint: changes.before.fingerprint
    });
    out.note({
      mutationId,
      url: loaded.url,
      ...loaded.id === void 0 ? {} : { objectId: loaded.id }
    });
    await this.server.call(
      "native.lds.putDoc",
      { url: loaded.url, data: changes.after.xml, writeDocInfo: true },
      out
    );
    const verified = await this.load({
      url: loaded.url,
      ...args.id === void 0 ? {} : { id: args.id },
      ...args.type === void 0 ? {} : { type: args.type }
    });
    const snapshot = verified.document.snapshot();
    try {
      verifyFields(changes.after.data, snapshot.data, form.fields, branches, changes.before.xml);
    } catch (error) {
      const fields3 = error instanceof HcmError ? error.details?.fields : void 0;
      const copies2 = Array.isArray(fields3) ? [...filled.keys()].filter((name2) => fields3.includes(name2)) : [];
      if (!(error instanceof HcmError) || !copies2.length) throw error;
      const sources = copies2.flatMap((name2) => {
        const source = filled.get(name2);
        return source ? [`${source} вместо ${name2}`] : [];
      });
      throw new HcmError(
        error.code,
        error.message,
        `${copies2.join(", ")}: сервер заполняет при сохранении документа из связанного объекта. Менять нужно связанное поле${sources.length ? `: ${sources.join(", ")}` : ""}. Остальные поля запроса сохранены: заново объект не создавать.`,
        error.details
      );
    }
    verifyRemovals(changes.after.data, snapshot.data, changes.changes, form.fields);
    await this.journal({
      mutationId,
      operation: "objects.patch",
      stage: "verified",
      fingerprint: snapshot.fingerprint
    });
    const serverChanged = Object.keys({ ...changes.after.data, ...snapshot.data }).filter(
      (key) => key !== "doc_info" && !branches.includes(key) && !sameData(changes.after.data[key], snapshot.data[key], {
        fieldTypes: shape.types,
        path: key
      })
    );
    return {
      ...verified.id === void 0 ? {} : { id: verified.id },
      type: snapshot.type,
      url: loaded.url,
      fingerprint: snapshot.fingerprint,
      changes: changes.changes,
      ...serverChanged.length ? { serverChanged: serverChanged.slice(0, 20) } : {},
      mutationId,
      mutationOutcome: "confirmed"
    };
  }
  async delete(args, out) {
    if (args.permanent !== true)
      throw new HcmError(
        "DELETE_MODE_REQUIRED",
        "Объект удаляется безвозвратно: для этого нужен permanent:true.",
        "Корзины у этой операции нет."
      );
    const explicitCatalog = args.catalog === void 0 ? void 0 : identifier(args.catalog, "catalog");
    const loaded = await this.load(args);
    const snapshot = loaded.document.snapshot();
    const objectId = requiredString(loaded.id, "ID объекта");
    const catalog = explicitCatalog ?? await this.resolveCatalog(snapshot.type, loaded.url);
    if (catalog !== void 0 && !await this.catalogHasId(catalog, objectId))
      throw new HcmError(
        "CATALOG_MISMATCH",
        "Объекта нет в каталоге, по которому проверяется удаление.",
        "Нужно указать каталог, в котором объект есть."
      );
    const mutationId = randomUUID3();
    await this.journal({ mutationId, operation: "objects.delete", stage: "prepared", objectId });
    out.note({ mutationId, objectId, url: loaded.url });
    await this.server.call("native.lds.deleteDoc", { url: loaded.url, strictDelete: true }, out);
    if (catalog !== void 0 && await this.catalogHasId(catalog, objectId)) {
      const info = await readServerInfo(this.server).catch(() => void 0);
      throw new HcmError(
        "READ_BACK_MISMATCH",
        "После удаления объект всё ещё есть в каталоге.",
        info?.database === "mssql" && info.versionServer.startsWith("2025.2.") ? "Сервер 2025.2 с MS SQL не удаляет документы, пока после запуска или простоя не сохранён ни один документ. Сохранить любой документ (objects.patch с resave) и повторить удаление." : "Перед повтором удаления прочитать объект. Причину сервер пишет в лог spxml_unibridge."
      );
    }
    await this.journal({
      mutationId,
      operation: "objects.delete",
      stage: catalog === void 0 ? "acknowledged" : "verified-absence",
      objectId
    });
    return {
      id: objectId,
      mutationId,
      mutationOutcome: "confirmed",
      verification: catalog === void 0 ? "server" : "catalog",
      ...catalog === void 0 ? {} : { catalog }
    };
  }
};

// src/operations/objects.ts
var previewEffect = (args) => args.preview === true ? "read" : void 0;
var MISSING_ITEM_HINT = "PLATFORM_SOAP-FAULT или PLATFORM_HTTP (HTTP 500) у элемента: обычно объекта с таким ID нет.";
var dbName = { type: "string", description: "База сервера, если объект не в основной базе." };
var target = { id: string, type: string, url: string, dbName };
var idsField = { type: "array", items: string, minItems: 1, maxItems: 100 };
function batchTarget(args) {
  const ids = args.ids;
  if (args.id !== void 0 || args.url !== void 0)
    throw new HcmError("INVALID_ARGUMENT", "ids: вместе с id или url не задаётся.");
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100 || ids.some((id) => typeof id !== "string" || !id.length))
    throw new HcmError("INVALID_ARGUMENT", "ids: список от 1 до 100 ID, каждый строкой.");
  const type = args.type === void 0 ? void 0 : identifier(args.type, "type");
  const db = args.dbName === void 0 ? void 0 : validateDbName(requiredString(args.dbName, "dbName"), "dbName");
  return {
    ids,
    common: {
      ...type === void 0 ? {} : { type },
      ...db === void 0 ? {} : { dbName: db }
    }
  };
}
var objectOperations = [
  operation({
    id: "objects.get",
    effect: "read",
    description: "Прочитать документ объекта по id или url; несколько объектов — ids (до 100), ответ — items, у непрочитанного в элементе error. fields — поля верхнего уровня. Повторяющийся элемент приходит списком и при одном значении. Из запрошенных полей: emptyFields — без значения (в data.data не попадают), fromCatalog — вычисляемые поля строки каталога, unknownFields — которых у типа нет.",
    inputSchema: schema({ ...target, fields, ids: idsField }),
    usualCause: "объекта с таким ID или адресом нет; ID строки каталога без своего типа объекта — не ID документа",
    run: async (context, args) => {
      if (args.ids === void 0) return context.objects.get(args);
      const { ids, common } = batchTarget(args);
      const items = [];
      let failed = 0;
      for (const id of ids) {
        try {
          items.push(await context.objects.get({ ...common, fields: args.fields, id }));
        } catch (error) {
          const refusal = context.pipeline.failure("objects.get", error).error;
          if (refusal.code.startsWith("PLATFORM_") && !isMissingLoadError(error)) throw error;
          failed++;
          items.push({ id, error: { code: refusal.code, message: refusal.message } });
        }
      }
      return {
        items,
        total: items.length,
        ...failed ? { failed, hint: MISSING_ITEM_HINT } : {}
      };
    }
  }),
  operation({
    id: "objects.create",
    effect: "write",
    effectFor: previewEffect,
    description: "Создать объект типа type с полями data. ID выдаёт сервер; после записи объект перечитывается и сверяется с запросом. preview:true проверяет поля, форму и базу без выделения ID и записи (эффект read). Обработчики, которые админка выполняет при создании, не запускаются.",
    inputSchema: schema({ type: string, data: object, dbName, formUrl: string, preview: boolean }, [
      "type",
      "data"
    ]),
    usualCause: "значение, которое тип объекта не принимает",
    run: (context, args, call) => context.objects.create(args, call.outcome)
  }),
  operation({
    id: "objects.patch",
    effect: "write",
    effectFor: previewEffect,
    description: "Изменить поля объекта, сохранив остальное содержимое документа. patch — {путь: значение} или список {op:'set'|'remove', path, value}; patchFiles — {путь: локальный_файл_UTF-8}; remove — пути, которые удалить; путь, которого в документе нет, — отказ, ничего не записано. preview:true ничего не записывает. Правка, которая ничего не меняет, не записывается: в ответе noop:true; resave:true записывает документ и без правок — сервер при сохранении заново заполняет поля, которые берёт из связанных объектов. expectedFingerprint отклоняет запись, если объект изменился после чтения; это сверка перед записью, а не блокировка.",
    inputSchema: schema({
      ...target,
      patch: {},
      patchFiles: {
        type: "object",
        additionalProperties: { type: "string", minLength: 1 },
        description: "Карта «путь поля → путь к локальному файлу UTF-8»."
      },
      remove: { type: "array", items: string },
      expectedFingerprint: string,
      preview: boolean,
      resave: boolean
    }),
    usualCause: "объекта с таким ID или адресом нет",
    run: (context, args, call) => context.objects.patch(args, call.outcome)
  }),
  operation({
    id: "objects.delete",
    effect: "write",
    description: 'Удалить документ объекта безвозвратно (или несколько через ids, до 100); permanent:true обязателен. Если у типа один каталог, клиент сам проверяет наличие и исчезновение в нём (иначе verification:"server"); catalog задаёт каталог явно.',
    inputSchema: schema({ ...target, ids: idsField, permanent: boolean, catalog: string }),
    usualCause: "объекта с таким ID или адресом нет",
    run: async (context, args, call) => {
      if (args.ids === void 0) return context.objects.delete(args, call.outcome);
      const { ids, common } = batchTarget(args);
      if (args.permanent !== true)
        throw new HcmError(
          "DELETE_MODE_REQUIRED",
          "Объекты удаляются безвозвратно: для этого нужен permanent:true.",
          "Корзины у этой операции нет."
        );
      const catalog = args.catalog === void 0 ? void 0 : identifier(args.catalog, "catalog");
      const items = [];
      const deletedIds = [];
      let failed = 0;
      for (const id of ids) {
        const itemOutcome = new WriteOutcome();
        try {
          const done = await context.objects.delete(
            { ...common, id, permanent: true, ...catalog === void 0 ? {} : { catalog } },
            itemOutcome
          );
          call.outcome.sending();
          deletedIds.push(done.id ?? id);
          items.push(done);
        } catch (error) {
          const verdict = itemOutcome.verdict("write", error);
          if (verdict.sent) {
            call.outcome.sending();
            call.outcome.note(verdict.ids);
          }
          const refusal = context.pipeline.failure("objects.delete", error).error;
          if (verdict.sent || refusal.code.startsWith("PLATFORM_") && !isMissingLoadError(error)) {
            if (!deletedIds.length) throw error;
            throw new HcmError(
              "DELETE_PARTIAL_FAILED",
              `Удаление прервалось на объекте ${id}: уже удалено ${deletedIds.length} из ${ids.length}. ${refusal.message}`,
              `Уже удалённые ID перечислены в details.deletedIds. ${verdict.sent ? `Запрос на удаление ${id} уже ушёл: проверить его состояние на сервере перед повтором.` : `Запрос на удаление ${id} не отправлялся.`} Повторять удаление уже удалённых объектов не нужно.${refusal.hint ? ` ${refusal.hint}` : ""}`,
              {
                deletedIds,
                failedId: id,
                total: ids.length,
                deleted: deletedIds.length,
                failed,
                causeCode: refusal.code,
                ...refusal.details?.status === void 0 ? {} : { status: refusal.details.status }
              },
              "indeterminate"
            );
          }
          failed++;
          items.push({ id, error: { code: refusal.code, message: refusal.message } });
        }
      }
      const hasMissing = items.some(
        (item) => "error" in item && (item.error.code === "PLATFORM_SOAP-FAULT" || item.error.code === "PLATFORM_HTTP")
      );
      return {
        items,
        total: items.length,
        deleted: deletedIds.length,
        failed,
        ...hasMissing ? { hint: MISSING_ITEM_HINT } : {}
      };
    }
  })
];

// src/operations/query.ts
var queryEffect = (args) => isStepReference(args) || args.query !== void 0 ? "execute" : "read";
async function fieldTypes(catalogShape, catalog, where) {
  if (typeof catalog !== "string" || !where || typeof where !== "object") return void 0;
  const typedValue = (value, checkEmpty) => looksLikeDate(value) || looksLikeReal(value) || looksLikeHexId(value) || checkEmpty && (value === null || value === "");
  const needsTypes = Object.values(where).some(
    (cond) => cond !== null && typeof cond === "object" ? Object.entries(cond).some(
      ([op, val]) => op !== "contains" && (Array.isArray(val) ? val : [val]).some((v) => typedValue(v, op !== "ne"))
    ) : typedValue(cond, true)
  );
  if (!needsTypes) return void 0;
  const shape = await catalogShape();
  return shape?.types.size ? shape.types : void 0;
}
var queryOperations = [
  operation({
    id: "runtime.query",
    effect: "unknown",
    effectFor: queryEffect,
    description: "Поиск в каталоге: {catalog, where, fields, order}, условия соединяются через «и»; order — поле или список полей каталога, по убыванию — «поле desc». Или запрос XQuery целиком: {query}; он требует права execute и возвращает строки каталога целиком (например return $e). Ответ: items, total; nextStartPosition есть, пока строки не кончились. Запрос, который возвращает отдельные значения, выполняет native.lds.xQuery.",
    inputSchema: schema({
      query: string,
      catalog: string,
      where: object,
      order: { anyOf: [string, { type: "array", items: string }] },
      fields,
      limit: { type: "integer", minimum: 1, maximum: 1e3 },
      startPosition: { type: "integer", minimum: 0, maximum: 1e6 }
    }),
    usualCause: "нет такого каталога или поля либо ошибка в запросе XQuery; точные имена показывает schema.types, поля каталога (query:true) — schema.get",
    run: async (context, args, call) => {
      if (args.query !== void 0 && args.catalog !== void 0)
        throw new HcmError("QUERY_ARGUMENT", "Нужно указать query или catalog, но не оба.");
      if (args.query !== void 0 && args.order !== void 0)
        throw new HcmError(
          "QUERY_ARGUMENT",
          "order работает с catalog.",
          "В тексте XQuery сортировку пишут сами: order by $e/поле."
        );
      if (typeof args.catalog === "string" && /^[A-Za-z_]\w*\.[\w.]+$/.test(args.catalog))
        throw new HcmError(
          "UNKNOWN_CATALOG",
          `${args.catalog} — общий список сервера, а не каталог.`,
          `Его элементы читает запрос XQuery: for $e in ${args.catalog} return $e.`
        );
      let reading;
      const catalogShape = () => reading ??= context.schema.catalogShape({ catalog: requiredString(args.catalog, "catalog") }).catch(() => void 0);
      const query = args.query === void 0 ? catalogQuery(
        args.catalog,
        args.where,
        args.order,
        await fieldTypes(catalogShape, args.catalog, args.where)
      ) : requiredString(args.query, "query");
      if (args.query === void 0 && args.order !== void 0) {
        const shape2 = await catalogShape();
        const repeated = orderFields(args.order).map((item) => item.field).filter((field) => shape2?.repeated.has(field));
        if (repeated.length)
          throw new HcmError(
            "INVALID_ARGUMENT",
            `order: поле хранит несколько значений, сортировать по нему нельзя: ${repeated.join(", ")}.`,
            "Нужно выбрать поле с одним значением: у такого в schema.get нет multiple:true.",
            { fields: repeated }
          );
      }
      const limit = boundedInteger(args.limit, 20, 1e3, "limit");
      if (limit === 0)
        throw new HcmError("INVALID_ARGUMENT", "limit: нужно целое число от 1 до 1000.");
      const startPos = boundedInteger(args.startPosition, 0, 1e6, "startPosition");
      const sql = args.query !== void 0 && /^\s*sql\s*:/i.test(query);
      if (args.query !== void 0 && !sql) call.effect = "read";
      let response;
      try {
        const request = {
          query,
          startPos,
          maxCount: limit,
          expectToReadAll: false
        };
        response = await (sql ? context.server.call("native.lds.xQuery", request, call.outcome) : context.server.read("native.lds.xQuery", request));
      } catch (error) {
        const refused = error instanceof WsHcmApiError && error.kind === "soap-fault";
        const sqlRefused = sql && error instanceof WsHcmApiError && error.status === 500 && error.requestSent !== false && !loginFailed(error) && (error.kind === "soap-fault" || error.kind === "http");
        if (refused || sqlRefused) context.logs.serverWroteLog();
        if (sqlRefused) {
          throw new HcmError(
            `PLATFORM_${error.kind.toUpperCase()}`,
            "Сервер отклонил SQL-запрос (HTTP 500).",
            'Сервер отклонил SQL-запрос через LDS: проверить синтаксис SQL или выполнить его через execute.script с XQuery("sql: …"). Подробности могут быть в логах spxml_unibridge и xhttp.',
            { status: 500 }
          );
        }
        let reason;
        if (refused)
          for (const [catalog, fields3] of args.query === void 0 ? [
            [
              requiredString(args.catalog, "catalog"),
              [
                ...Object.keys(inputObject(args.where ?? {}, "where")),
                ...orderFields(args.order).map((item) => item.field)
              ]
            ]
          ] : xqueryNames(query)) {
            reason = await context.schema.explainQuery(catalog, fields3).catch(() => void 0);
            if (reason) break;
          }
        throw reason ?? error;
      }
      const read = queryPage(response, startPos, limit, args.fields, args.query !== void 0);
      const page = { ...read, items: read.items.map(withoutFalseOffset) };
      if (args.query !== void 0 && !sql && /^\s*select\b/i.test(query) && page.items.length === 0 && page.incomplete === true) {
        page.hint = 'Запрос похож на SQL, но аргумент query принимает XQuery (например for $e in collaborators return $e). Выполнить SQL можно через execute.script с XQuery("sql: …").';
      }
      if (!page.items.length && args.query === void 0) {
        const missing = await context.schema.explainQuery(requiredString(args.catalog, "catalog"), []).catch(() => void 0);
        if (missing) throw missing;
      }
      const requested = Array.isArray(args.fields) ? args.fields : [];
      const absent = page.items.length ? requested.filter((field) => page.items.every((item) => !Object.hasOwn(item, field))) : args.query === void 0 ? requested : [];
      const lacking = page.items.some(
        (item) => requested.some((field) => !Object.hasOwn(item, field))
      );
      if (!absent.length && !lacking && !page.items.some(hasStructure)) return page;
      const shape = args.query === void 0 ? await catalogShape() : await context.schema.catalogShape({ type: rowTag(response) ?? "" }).catch(() => void 0);
      if (!shape) return page;
      const unknownFields = shape.fields.size ? absent.filter((field) => !shape.fields.has(field)) : [];
      const asked = requested.filter(
        (field) => shape.fields.has(field) && ![...shape.repeated].some((path) => path.startsWith(`${field}.`))
      );
      return {
        ...page,
        items: page.items.map((item) => {
          const row = withRepeated(item, shape.repeated);
          for (const field of asked)
            if (!Object.hasOwn(row, field)) row[field] = shape.repeated.has(field) ? [] : "";
          return projectFields(row, args.fields);
        }),
        ...unknownFields.length ? {
          unknownFields,
          hint: [
            page.hint,
            "Полей из unknownFields нет в строке каталога. Поле документа читает objects.get."
          ].filter(Boolean).join(" ")
        } : {}
      };
    }
  })
];

// src/operations/results.ts
var resultOperations = [
  operation({
    id: "results.export",
    effect: "read",
    writesLocalDisk: true,
    description: "Сохранить большой результат целиком в файл на этом компьютере: json — как есть, jsonl — по строке на элемент списка ответа, text — текст лога или файла. Папка должна существовать. Право write сервера не нужно (в MCP — hcm_result_export или hcm_api_write).",
    inputSchema: schema(
      {
        resultId: string,
        path: string,
        format: { type: "string", enum: ["json", "jsonl", "text"] },
        overwrite: boolean
      },
      ["resultId", "path"]
    ),
    run: (context, args) => context.results.export(args)
  }),
  operation({
    id: "results.read",
    effect: "read",
    description: "Дочитать сохранённый результат по resultId: список — по элементам, текст лога или файла — по символам. format:json читает любой результат как текст JSON по частям.",
    inputSchema: schema(
      {
        resultId: string,
        offset: integer,
        limit: integer,
        format: { type: "string", enum: ["auto", "json", "text"] }
      },
      ["resultId"]
    ),
    reply: { store: "never" },
    run: (context, args) => context.results.read(
      requiredString(args.resultId, "resultId"),
      args.offset,
      args.limit,
      args.format
    )
  })
];

// src/operations/rpc.ts
var rpcOperations = [
  operation({
    id: "rpc.call",
    effect: "execute",
    description: "Вызвать функцию библиотеки сервера: {library, method, arguments:[…]}. Строки, целые, логические значения и null передаются как есть; дата, объект, XML и большое целое — как {valueType, lexicalValue}. async:true запускает фоновой задачей.",
    inputSchema: schema(
      { library: string, method: string, arguments: { type: "array" }, async: boolean },
      ["library", "method"]
    ),
    summary: "Вызвать функцию: {library, method, arguments:[…]}; async:true запускает фоновой задачей.",
    usualCause: "нет такой функции, неверные аргументы или ошибка внутри функции",
    run: async (context, args, call) => {
      const target2 = `${identifier(args.library, "library")}.${identifier(args.method, "method")}`;
      const supplied = args.arguments ?? [];
      if (!Array.isArray(supplied))
        throw new HcmError("INVALID_ARGUMENT", "arguments: нужен массив.");
      const encoded = supplied.map(
        (value) => value !== null && typeof value === "object" ? inputObject(value, "аргумент функции") : rpcArgument(value)
      );
      const operationId = args.async === true ? "web.spxml.callMethodAsync" : "native.rpc.call";
      const nativeArgs = { target: target2, args: encoded };
      try {
        prepare(nativeArgs, context.pipeline.describe(operationId).inputSchema);
      } catch (error) {
        const index = error instanceof ArgumentError && /^args\.args\[(\d+)\]/.exec(error.message);
        if (!index) throw error;
        throw new HcmError(
          "INVALID_RPC_ARGUMENT",
          `arguments[${index[1]}]: объект должен быть вида {valueType, lexicalValue}.`,
          "Строки, целые числа, true, false и null передаются как есть. Остальное — явно: {valueType:'date', lexicalValue:'2026-10-01T00:00:00'}, {valueType:'integer', lexicalValue:'6148914691236517121'}, {valueType:'real', lexicalValue:'1.5'}."
        );
      }
      for (const argument of encoded)
        if (typeof argument.lexicalValue === "string") escapeXml(argument.lexicalValue);
      let response;
      try {
        response = await context.server.call(operationId, nativeArgs, call.outcome);
      } catch (error) {
        if (error instanceof WsHcmApiError && error.status === 500) {
          context.logs.serverWroteLog();
          const reason = await context.rpcCatalog.refusal(target2).catch(() => void 0);
          if (reason) throw reason;
        }
        throw error;
      }
      return args.async === true ? withoutXmlFormatting(response) : rpcValue(response);
    }
  }),
  operation({
    id: "rpc.list",
    effect: "read",
    description: "Найти функции библиотек сервера: query, library, method. Без all — только те, что можно вызвать с клиента (rpc.call); all:true добавляет функции, которые вызываются только из кода на сервере (serverOnly:true). Список не говорит о типах аргументов и о том, меняет ли функция данные.",
    inputSchema: schema({
      query: { type: "string", maxLength: 512 },
      library: { type: "string", maxLength: 128, pattern: "^[A-Za-z_][A-Za-z0-9_]*$" },
      method: { type: "string", maxLength: 128, pattern: "^[A-Za-z_][A-Za-z0-9_]*$" },
      all: boolean,
      cursor: { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
      limit: { type: "integer", minimum: 1, maximum: 100 }
    }),
    summary: "Найти функции, разрешённые для вызова с клиента: query, library, method; all:true — вместе с функциями только для кода на сервере.",
    run: (context, args) => context.rpcCatalog.list(args, context.pageBytes)
  }),
  operation({
    id: "rpc.describe",
    effect: "read",
    description: "Параметры функции по targetId «библиотека.функция»; source:true добавляет до 8 КБ её кода. serverOnly:true в ответе — функция вызывается только из кода на сервере. Сама функция не вызывается.",
    inputSchema: schema(
      {
        targetId: {
          type: "string",
          maxLength: 257,
          pattern: "^[A-Za-z_][A-Za-z0-9_]*\\.[A-Za-z_][A-Za-z0-9_]*$"
        },
        source: boolean
      },
      ["targetId"]
    ),
    summary: "Параметры функции по targetId «библиотека.функция»; source:true добавляет код. Знает и функции, которые вызываются только из кода на сервере.",
    run: (context, args) => context.rpcCatalog.describe(requiredString(args.targetId, "targetId"), args)
  })
];

// src/operations/schema.ts
var schemaPage = { search: string, limit: { type: "integer", minimum: 1 }, cursor: integer };
var schemaOperations = [
  operation({
    id: "schema.get",
    effect: "read",
    description: "Поля типа объекта: свои, унаследованные, настраиваемые и поля каталога, с заголовками на языке сервера. deep:true — вложенные поля любой глубины сразу, а не один уровень. Ответ постраничный.",
    inputSchema: schema({
      ...schemaPage,
      type: string,
      url: string,
      path: string,
      deep: boolean,
      origin: {
        type: "array",
        items: { type: "string", enum: ["own", "inherited", "custom", "catalog"] }
      },
      kind: string,
      include: { type: "array", items: { type: "string", enum: ["methods"] } },
      language: string
    }),
    usualCause: "формы по этому адресу нет или имя типа указано неверно; точные имена типов и каталогов показывает schema.types",
    run: (context, args) => context.schema.get(args, context.pageBytes)
  }),
  operation({
    id: "schema.types",
    effect: "read",
    description: "Типы объектов сервера: тип, каталог, заголовок, число настраиваемых полей. Каталога у типа может не быть. За типами — каталоги без своего типа объекта: строка без type, документов у их строк нет.",
    inputSchema: schema(schemaPage),
    run: (context, args) => context.schema.types(args)
  })
];

// src/operations/scripts.ts
var AGENT_LIST_TARGET = "tools.amgr_get_agent_list_json";
var AGENT_CANCEL_TARGET = "tools.amgr_cancel_agent";
function readAgentRunList(context, signal) {
  return withRequestSignal(
    signal,
    async () => decodeAgentListResponse(
      await context.server.read("native.rpc.call", { target: AGENT_LIST_TARGET, args: [] })
    )
  );
}
var scriptOperations = [
  operation({
    id: "execute.script",
    effect: "execute",
    description: "Выполнить код SP-XML Script на сервере. Код присваивает массив переменной RESULT; числа и логические значения приходят строками, дату нужно приводить к строке в коде (StrDate, StrXmlDate): на части версий сервера сама дата в ответ не попадает. params — объект JSON, в коде это готовая переменная PARAMS. На сервер ничего не устанавливается. Код может менять данные, отката нет.",
    inputSchema: schema(
      {
        code: { type: "string", minLength: 1 },
        params: { type: "object" }
      },
      ["code"]
    ),
    run: (context, args, call) => context.server.runCode(prepareScript(args.code, args.params), call.outcome)
  }),
  operation({
    id: "agents.run",
    effect: "execute",
    description: "Запустить агента сервера в отдельном штатном потоке и по умолчанию дождаться завершения по списку запусков (до waitTimeoutMs, по умолчанию 120000 мс). С wait:false возвращает threadId сразу. Повторный запуск уже работающего агента отклоняется (started:false), если не задан allowConcurrent:true. Ошибку в коде агента ответ не показывает: она в логе xhttp.",
    inputSchema: schema(
      {
        id: { type: "string", description: "ID агента сервера (server_agent)." },
        objectId: { type: "string", description: "ID объекта: в коде агента это OBJECT_ID." },
        objectIds: {
          type: "array",
          items: string,
          maxItems: 1e3,
          description: "ID нескольких объектов: в коде агента это OBJECTS_ID_STR, через «;»."
        },
        wait: {
          type: "boolean",
          description: "Ждать завершения агента по списку запусков (по умолчанию true). false запускает в фоне и сразу возвращает threadId."
        },
        waitTimeoutMs: {
          type: "integer",
          minimum: MIN_AGENT_WAIT_TIMEOUT_MS,
          maximum: MAX_AGENT_WAIT_TIMEOUT_MS,
          description: "Предел ожидания завершения в миллисекундах (1000–3600000, по умолчанию 120000). Несовместим с wait:false."
        },
        allowConcurrent: {
          type: "boolean",
          description: "Разрешить параллельный запуск, если этот агент уже выполняется (по умолчанию false)."
        }
      },
      ["id"]
    ),
    summary: "Запустить агента сервера в отдельном потоке по ID: {id, wait?, waitTimeoutMs?, allowConcurrent?, objectId?, objectIds?}.",
    details: "Запускает отдельный поток сервера, не держит HTTP-запрос на время работы агента и сохраняет дату последнего запуска. Проверка дубля смотрит очередь ag_running до запуска (это не атомарная блокировка при одновременных запросах; для агентов на C# очередь сервером не ведётся). По умолчанию ждёт завершения через опрос списка запусков (до waitTimeoutMs, по умолчанию 120000 мс); при таймауте возвращает AGENT_WAIT_TIMEOUT с mutationOutcome:'confirmed' и threadId в details — повторять запуск не нужно, дождаться можно через agents.status {threadId, wait:true}, остановить — через agents.cancel. Параметры агента берутся из его документа. Агенты на C# не публикуют статус в списке запусков.",
    run: async (context, args, call) => {
      const agent = agentRun(args);
      const data2 = await context.server.runCode(
        prepareScript(agent.code, agent.params),
        call.outcome,
        isAgentLaunchIdle
      );
      const launch = parseAgentLaunch(data2);
      if (launch.kind === "already_running") {
        const running = launch.runningRecord;
        return {
          started: false,
          status: "running",
          ...running?.threadId ? { threadId: running.threadId } : {},
          ...running?.roleUID !== void 0 ? { roleUID: running.roleUID } : {},
          startedAt: running?.startedAt || launch.startedAt,
          hint: agentRunHint("already_running", running?.threadId)
        };
      }
      context.logs.serverWroteLog("agent");
      if (launch.kind === "refused") {
        return {
          started: false,
          startedAt: launch.startedAt,
          finishedAt: launch.finishedAt,
          hint: agentRunHint("refused")
        };
      }
      call.outcome.confirm();
      if (launch.threadId) call.outcome.note({ threadId: launch.threadId });
      if (launch.codeType === "cs") {
        return {
          started: true,
          status: agent.wait ? "unknown" : "running",
          ...launch.threadId ? { threadId: launch.threadId } : {},
          ...launch.roleUID !== void 0 ? { roleUID: launch.roleUID } : {},
          startedAt: launch.startedAt,
          hint: agentRunHint("unknown_cs")
        };
      }
      if (!launch.threadId) {
        throw new HcmError(
          "SCRIPT_RESPONSE",
          "Агент сервера запущен, но сервер не вернул ID потока (threadId).",
          "Повторять запуск не нужно: проверить запуски агента через agents.status.",
          {
            started: true,
            ...launch.roleUID !== void 0 ? { roleUID: launch.roleUID } : {},
            startedAt: launch.startedAt
          },
          "confirmed"
        );
      }
      if (!agent.wait) {
        return {
          started: true,
          status: "running",
          threadId: launch.threadId,
          ...launch.roleUID !== void 0 ? { roleUID: launch.roleUID } : {},
          startedAt: launch.startedAt,
          hint: agentRunHint("running")
        };
      }
      let waited;
      try {
        waited = await waitForAgentThread((signal) => readAgentRunList(context, signal), {
          threadId: launch.threadId,
          timeoutMs: agent.waitTimeoutMs,
          mode: "run",
          ...launch.roleUID !== void 0 ? { initialRoleUID: launch.roleUID } : {},
          initialStartedAt: launch.startedAt
        });
      } catch (error) {
        const causeCode = error instanceof WsHcmApiError ? `PLATFORM_${error.kind.toUpperCase()}` : error instanceof HcmError ? error.code : void 0;
        const status = error instanceof WsHcmApiError ? error.status : void 0;
        throw new HcmError(
          "AGENT_STATUS_FAILED",
          "Агент сервера запущен, но проверить его состояние не удалось.",
          `Повторять запуск не нужно (поток ${launch.threadId}): проверить состояние через agents.status или остановить через agents.cancel.`,
          {
            started: true,
            threadId: launch.threadId,
            ...launch.roleUID !== void 0 ? { roleUID: launch.roleUID } : {},
            startedAt: launch.startedAt,
            ...causeCode !== void 0 ? { causeCode } : {},
            ...status !== void 0 ? { status } : {}
          },
          "confirmed"
        );
      }
      if (waited.kind === "timeout") {
        const roleUID2 = waited.roleUID ?? launch.roleUID;
        const startedAt = waited.startedAt || launch.startedAt;
        throw new HcmError(
          "AGENT_WAIT_TIMEOUT",
          `Агент сервера не завершился за ${agent.waitTimeoutMs} мс и продолжает работу.`,
          `Повторять запуск не нужно (поток ${launch.threadId}): проверить состояние через agents.status или остановить через agents.cancel.`,
          {
            started: true,
            threadId: launch.threadId,
            ...roleUID2 !== void 0 ? { roleUID: roleUID2 } : {},
            startedAt
          },
          "confirmed"
        );
      }
      if (waited.kind === "missing") {
        const roleUID2 = waited.roleUID ?? launch.roleUID;
        return {
          started: true,
          status: "unknown",
          threadId: launch.threadId,
          ...roleUID2 !== void 0 ? { roleUID: roleUID2 } : {},
          startedAt: waited.startedAt || launch.startedAt,
          hint: agentRunHint("unknown_missing")
        };
      }
      context.logs.serverWroteLog("agent");
      const record2 = waited.record;
      const roleUID = record2.roleUID ?? launch.roleUID;
      return {
        started: true,
        status: record2.status,
        threadId: record2.threadId,
        ...roleUID !== void 0 ? { roleUID } : {},
        startedAt: record2.startedAt || launch.startedAt,
        ...record2.finishedAt ? { finishedAt: record2.finishedAt } : {},
        hint: agentRunHint(record2.status === "cancelled" ? "cancelled" : "finished")
      };
    }
  }),
  operation({
    id: "agents.status",
    effect: "read",
    description: "Показать текущие и недавно завершённые запуски агентов сервера (до 100 последних завершённых). Фильтры: id, threadId, status, limit. При заданном threadId можно включить wait:true для ожидания завершения (до waitTimeoutMs, по умолчанию 120000 мс).",
    inputSchema: schema({
      id: { type: "string", description: "Фильтр по ID агента сервера (0x… или десятичный)." },
      threadId: {
        type: "string",
        description: "Фильтр по ID потока запуска (64-битное целое строкой)."
      },
      status: {
        type: "string",
        enum: ["running", "finished", "cancelled"],
        description: "Фильтр по состоянию: running, finished или cancelled."
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: MAX_AGENT_STATUS_LIMIT,
        description: `Количество записей в ответе (1–${MAX_AGENT_STATUS_LIMIT}, по умолчанию ${DEFAULT_AGENT_STATUS_LIMIT}).`
      },
      wait: {
        type: "boolean",
        description: "Ждать завершения запуска с заданным threadId (требует threadId)."
      },
      waitTimeoutMs: {
        type: "integer",
        minimum: MIN_AGENT_WAIT_TIMEOUT_MS,
        maximum: MAX_AGENT_WAIT_TIMEOUT_MS,
        description: "Предел ожидания в миллисекундах (1000–3600000, по умолчанию 120000; требует wait:true и threadId)."
      }
    }),
    summary: "Состояние запусков агентов сервера: {id?, threadId?, status?, limit?, wait?, waitTimeoutMs?}.",
    details: "Читает список запусков без права execute (сначала выполняющиеся, затем свежие завершённые). При wait:true ждёт завершения или отмены указанного threadId; по истечении waitTimeoutMs отвечает AGENT_WAIT_TIMEOUT.",
    reply: {
      list: {
        key: "runs",
        summary: (item) => {
          const r = item;
          return {
            id: r.id,
            code: r.code,
            status: r.status,
            threadId: r.threadId,
            startedAt: r.startedAt,
            ...r.finishedAt ? { finishedAt: r.finishedAt } : {}
          };
        }
      }
    },
    run: async (context, args) => {
      const id = args.id === void 0 ? void 0 : parseAgentId(args.id, "id");
      const threadId = args.threadId === void 0 ? void 0 : parseAgentThreadId(args.threadId, "threadId");
      const status = args.status;
      const limit = args.limit === void 0 ? DEFAULT_AGENT_STATUS_LIMIT : args.limit;
      const wait = args.wait === true;
      if (wait && threadId === void 0) {
        throw new HcmError(
          "INVALID_ARGUMENT",
          "wait: true требует указать threadId.",
          "Передать threadId из ответа agents.run или agents.status."
        );
      }
      if (!wait && args.waitTimeoutMs !== void 0) {
        throw new HcmError(
          "INVALID_ARGUMENT",
          "waitTimeoutMs используется только вместе с wait: true и threadId."
        );
      }
      const waitTimeoutMs = parseAgentWaitTimeout(args.waitTimeoutMs);
      if (!wait) {
        const records = await readAgentRunList(context);
        return filterAgentRuns(records, {
          ...id === void 0 ? {} : { id },
          ...threadId === void 0 ? {} : { threadId },
          ...status === void 0 ? {} : { status },
          limit
        });
      }
      const waited = await waitForAgentThread((signal) => readAgentRunList(context, signal), {
        threadId,
        timeoutMs: waitTimeoutMs,
        mode: "status"
      });
      if (waited.kind === "timeout") {
        throw new HcmError(
          "AGENT_WAIT_TIMEOUT",
          `Агент сервера (поток ${threadId}) не завершился за ${waitTimeoutMs} мс и продолжает работу.`,
          "Повторить ожидание через agents.status или остановить запуск через agents.cancel.",
          {
            threadId,
            ...waited.roleUID !== void 0 ? { roleUID: waited.roleUID } : {},
            ...waited.startedAt ? { startedAt: waited.startedAt } : {}
          }
        );
      }
      if (waited.kind === "missing") {
        return { runs: [], total: 0 };
      }
      return filterAgentRuns([waited.record], {
        ...id === void 0 ? {} : { id },
        threadId,
        ...status === void 0 ? {} : { status },
        limit
      });
    }
  }),
  operation({
    id: "agents.cancel",
    effect: "write",
    description: "Остановить выполняющегося агента сервера по ID потока (threadId). Если roleUID не указан, клиент находит его среди работающих запусков; если агент не выполняется, отвечает AGENT_NOT_RUNNING без отправки запроса. Уже сделанные изменения не откатываются.",
    inputSchema: schema(
      {
        threadId: {
          type: "string",
          description: "ID потока работающего агента сервера (из agents.run или agents.status)."
        },
        roleUID: {
          type: "string",
          maxLength: 128,
          description: "Идентификатор роли сервера (на одиночном сервере 2025.2 может быть пустой строкой). Если не указан, определяется по threadId среди работающих запусков."
        }
      },
      ["threadId"]
    ),
    summary: "Остановить работающего агента сервера по threadId: {threadId, roleUID?}.",
    details: "Ставит поток в очередь отмены роли сервера (обрабатывается сервером за несколько секунд). Уже сделанные изменения не откатываются; итоговое состояние показывает agents.status.",
    run: async (context, args, call) => {
      const threadId = parseAgentThreadId(args.threadId, "threadId");
      let roleUID = args.roleUID === void 0 ? void 0 : parseAgentRoleUID(args.roleUID, "roleUID");
      if (roleUID === void 0) {
        const records = await readAgentRunList(context);
        const record2 = records.find((item) => item.threadId === threadId);
        if (!record2) {
          throw new HcmError(
            "AGENT_NOT_RUNNING",
            `Работающий агент сервера с потоком ${threadId} не найден.`,
            "Проверить список запусков через agents.status.",
            { threadId },
            "not_sent"
          );
        }
        if (record2.status !== "running") {
          throw new HcmError(
            "AGENT_NOT_RUNNING",
            `Агент сервера (поток ${threadId}) уже завершился (${record2.status}).`,
            "Проверить список запусков через agents.status.",
            { threadId, status: record2.status },
            "not_sent"
          );
        }
        if (record2.roleUID === void 0) {
          throw new HcmError(
            "AGENT_STATUS_RESPONSE",
            `Сервер не вернул roleUID для работающего потока ${threadId}.`,
            "Передать roleUID явно или проверить список запусков через agents.status.",
            { threadId },
            "not_sent"
          );
        }
        roleUID = record2.roleUID;
      }
      await context.server.call(
        "native.rpc.call",
        {
          target: AGENT_CANCEL_TARGET,
          args: [rpcArgument(roleUID), rpcArgument(threadId)]
        },
        call.outcome
      );
      context.logs.serverWroteLog("agent");
      return {
        cancelled: true,
        threadId,
        roleUID,
        mutationOutcome: "confirmed",
        hint: "Запрос на отмену передан в очередь роли сервера (обрабатывается в течение нескольких секунд). Уже сделанные изменения не откатываются; итоговое состояние покажет agents.status."
      };
    }
  })
];

// src/operations.ts
var composite = [
  ...fileOperations,
  ...connectionOperations,
  ...queryOperations,
  ...objectOperations,
  ...schemaOperations,
  ...logOperations,
  ...resultOperations,
  ...rpcOperations,
  ...scriptOperations,
  ...batchOperations
];
var specs = [...composite, ...nativeOperations].map(
  (spec) => Object.freeze(spec)
);
var operations = freezeRegistry(specs.map(definitionOf));
var byId = new Map(operations.map((operation2) => [operation2.id, operation2]));
if (byId.size !== operations.length) throw new Error("ID операции runtime повторяется");
var specById = new Map(specs.map((spec) => [spec.id, spec]));
function operationSpec(id) {
  return specById.get(id);
}
function operationDefinition(id) {
  return byId.get(id);
}
function operationWritesLocalDisk(id, args, inBatch = false) {
  const rule = specById.get(id)?.writesLocalDisk;
  if (rule === void 0) return false;
  if (rule === true) return true;
  return rule(
    args,
    inBatch,
    (stepId, stepArgs) => operationWritesLocalDisk(stepId, stepArgs, true)
  );
}
function operationSearchRank(operation2, query) {
  const id = operation2.id.toLowerCase();
  if (id === query) return 5;
  if (id.split(".").includes(query)) return 4;
  if (id.includes(query)) return 3;
  const text4 = `${operation2.title} ${operation2.description}`.toLowerCase();
  if (!text4.includes(query)) return 0;
  return text4.split(/[^\p{L}\p{N}_]+/u).includes(query) ? 2 : 1;
}

// src/operation-map.ts
var PROTOCOL = "protocol";
var TOPICS = [
  {
    id: "functions",
    title: "Функции библиотек сервера: найти, посмотреть параметры и код, вызвать",
    operations: ["rpc.list", "rpc.describe", "rpc.call"]
  },
  {
    id: "tasks",
    title: "Фоновые задачи: запустить, узнать состояние, остановить",
    operations: [
      "web.spxml.callMethodAsync",
      "web.spxml.getAsyncMethodStatus",
      "web.spxml.getBackgroundTasksByName",
      "web.spxml.killAsyncMethod"
    ]
  },
  {
    id: "agents",
    title: "Агенты сервера: запустить, узнать состояние, остановить",
    operations: ["agents.run", "agents.status", "agents.cancel"]
  },
  {
    id: "files",
    title: "Файлы сервера по адресу x-local://…: проверить, прочитать, показать папку, записать, удалить, загрузить",
    operations: [
      "files.exists",
      "files.read",
      "files.list",
      "files.write",
      "files.delete",
      "web.pages.uploadFile",
      "web.pages.uploadChunk",
      "web.pages.clearUploadChunks"
    ]
  },
  {
    id: "documents",
    title: "Документ объекта как XML: чтение, сохранение, удаление",
    operations: [
      "native.lds.loadDoc",
      "native.lds.putDoc",
      "native.lds.deleteDoc",
      "native.lds.getNewObjectId",
      "native.physicalDocuments.createFromXml"
    ]
  },
  {
    id: "server",
    title: "Сведения о сервере и проверка служб",
    operations: [
      "server.info",
      "native.spxml2.getAppInfo",
      "anonymous.diagnostics.portal",
      "anonymous.diagnostics.xhttpInfo",
      "web.websocket.heartbeat"
    ]
  },
  {
    id: "forms",
    title: "Формы, тексты интерфейса и картинки",
    operations: [
      "native.spxml2.getForm",
      "web.pages.getScreenForm",
      "web.pages.getUiText",
      "native.resources.getImage",
      "native.resources.getCompoundResource"
    ]
  },
  {
    id: "basic",
    title: "Основные операции: по ID нужны в runtime.batch (несколько операций одним вызовом); у остальных есть свои команды и инструменты",
    operations: [],
    prefixes: ["runtime.", "objects.", "schema.", "logs.", "results.", "execute."]
  },
  {
    id: PROTOCOL,
    title: "Прямые вызовы протокола: сырой XQuery и RPC, открытие и закрытие сессий. Обычно не нужны",
    operations: []
  }
];
var topicOfOperation = /* @__PURE__ */ new Map();
for (const operation2 of operations) {
  const topic = TOPICS.find((item) => item.operations.includes(operation2.id)) ?? TOPICS.find((item) => item.prefixes?.some((prefix) => operation2.id.startsWith(prefix))) ?? TOPICS.find((item) => item.id === PROTOCOL);
  topicOfOperation.set(operation2.id, topic);
  const listed = topic.operations.includes(operation2.id);
  if (listed !== Boolean(operationSpec(operation2.id)?.summary))
    throw new Error(
      `${listed ? "Операция темы без summary" : "Операция с summary не названа в теме"}: ${operation2.id}`
    );
}
for (const topic of TOPICS)
  for (const id of topic.operations)
    if (topicOfOperation.get(id) !== topic) throw new Error(`Неизвестная операция в теме: ${id}`);
function operationMap() {
  return {
    topics: TOPICS.map((topic) => ({
      topic: topic.id,
      title: topic.title,
      ...topic.operations.length ? { operations: [...topic.operations] } : { count: operations.filter((item) => topicOfOperation.get(item.id) === topic).length }
    })),
    total: operations.length,
    effects: Object.fromEntries(
      ["read", "write", "execute", "unknown"].map((effect) => [effect, operations.filter((item) => item.effect === effect).length]).filter(([, count]) => count)
    ),
    hint: 'Операции темы с описаниями: api.list с topic; операции одного эффекта: query "read", "write", "execute" или "unknown" (в CLI также --effect). Эффект — требуемое право (unknown зависит от аргументов: запрос, пакет). Аргументы и ограничения одной операции: api.describe по её id.'
  };
}
function operationTopic(id) {
  return topicOfOperation.get(id)?.id ?? PROTOCOL;
}
function operationOrder(id) {
  const position = (topicOfOperation.get(id)?.operations ?? []).indexOf(id);
  return position < 0 ? Number.MAX_SAFE_INTEGER : position;
}
function operationSummary(id) {
  return operationSpec(id)?.summary;
}
function operationNotes(id) {
  return operationSpec(id)?.details;
}
function requireTopic(id) {
  if (TOPICS.some((topic) => topic.id === id)) return id;
  throw new HcmError(
    "UNKNOWN_TOPIC",
    "Такой темы нет.",
    `Темы: ${TOPICS.map((topic) => topic.id).join(", ")}.`
  );
}
function overviewMatches(id, query) {
  const topic = topicOfOperation.get(id);
  return `${topic?.title} ${operationSummary(id) ?? ""}`.toLowerCase().includes(query);
}

// src/catalog.ts
function listHcmOperations(filter = {}) {
  const asked = filter.query?.toLowerCase().trim();
  const effect = filter.effect ?? ["read", "write", "execute", "unknown"].find((name2) => name2 === asked);
  const query = effect && effect === asked ? void 0 : asked;
  const topic = filter.topic === void 0 ? void 0 : requireTopic(filter.topic);
  const selected = operations.filter(
    (operation2) => (!topic || operationTopic(operation2.id) === topic) && (!filter.group || operation2.group === filter.group) && (!effect || operation2.effect === effect) && (!query || operationSearchRank(operation2, query) > 0 || overviewMatches(operation2.id, query))
  );
  if (topic && !query)
    selected.sort((left, right) => operationOrder(left.id) - operationOrder(right.id));
  if (query)
    selected.sort(
      (left, right) => operationSearchRank(right, query) - operationSearchRank(left, query)
    );
  const start = boundedInteger(filter.cursor, 0, Number.MAX_SAFE_INTEGER, "cursor");
  const limit = boundedInteger(filter.limit, 30, 1e3, "limit");
  if (limit === 0)
    throw new HcmError("INVALID_ARGUMENT", "limit: нужно целое число от 1 до 1000.", void 0, {
      path: "limit"
    });
  return {
    operations: selected.slice(start, start + limit),
    total: selected.length,
    ...start + limit < selected.length ? { nextCursor: start + limit } : {}
  };
}
function describeHcmOperation(id) {
  if (typeof id !== "string" || id.length > 128 || !/^[A-Za-z][A-Za-z0-9_.]*$/.test(id))
    throw new HcmError(
      "INVALID_OPERATION_ID",
      "ID операции записан неверно: допустимы латинские буквы, цифры, точка и _, первой идёт буква, не больше 128 знаков."
    );
  const operation2 = operationDefinition(id);
  if (!operation2)
    throw new HcmError("UNKNOWN_OPERATION", `Операции ${id} нет.`, unknownOperationHint(id), {
      operationId: id
    });
  return operation2;
}
function operationEffect(id, args = {}) {
  return effectOf(id)(args);
}
function effectOf(id) {
  describeHcmOperation(id);
  const operation2 = operationSpec(id);
  return (args) => operation2.effectFor?.(args, effectOf) ?? operation2.effect;
}
function unknownOperationHint(id, name2 = (known) => known) {
  if (name2(id) !== id) return `${id} вызывается как ${name2(id)}, а не по ID операции.`;
  const asked = id.split(".").at(-1).toLowerCase();
  const near = operations.map((item) => item.id).filter((known) => isSimilarName(known.split(".").at(-1).toLowerCase(), asked));
  return `${similarHint(near)}Список операций показывает ${name2("api.list")}.`;
}

// src/frontend-names.ts
var NAMES = {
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
    "client.uploadFile"
  ],
  "native.lds.loadDoc": [
    "hcm_api_read (native.lds.loadDoc)",
    "wtctl doc get",
    'client.call("native.lds.loadDoc")'
  ],
  "native.lds.putDoc": [
    "hcm_api_write (native.lds.putDoc)",
    "wtctl doc put",
    'client.call("native.lds.putDoc")'
  ],
  "native.lds.deleteDoc": [
    "hcm_api_write (native.lds.deleteDoc)",
    "wtctl doc delete",
    'client.call("native.lds.deleteDoc")'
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
    "client.heartbeat"
  ],
  "api.list": ["hcm_api_list", "wtctl api list", "listHcmOperations"],
  "api.describe": ["hcm_api_describe", "wtctl api describe", "describeHcmOperation"]
};
var PATTERN = new RegExp(
  `(?<![\\w.])(?:${Object.keys(NAMES).map((id) => id.replaceAll(".", "\\.")).join("|")})(?!\\w|\\.\\w)`,
  "g"
);
var FRONTEND_INDEX = { mcp: 0, cli: 1, sdk: 2 };
function frontendName(id, frontend) {
  return Object.hasOwn(NAMES, id) ? NAMES[id]?.[FRONTEND_INDEX[frontend]] ?? id : id;
}
function renamed(text4, frontend) {
  return text4.replace(PATTERN, (id, offset, source) => {
    const label = frontendName(id, frontend);
    const prefix = label.indexOf(id);
    if (prefix > 0 && offset >= prefix && source.slice(offset - prefix, offset - prefix + label.length) === label) {
      return id;
    }
    return label;
  });
}
function renameErrorFields(error, frontend) {
  const unknown = error.code === "UNKNOWN_OPERATION";
  const asked = error.details?.operationId;
  return {
    message: unknown ? error.message : renamed(error.message, frontend),
    hint: error.hint === void 0 ? void 0 : unknown && typeof asked === "string" ? unknownOperationHint(asked, (id) => frontendName(id, frontend)) : renamed(error.hint, frontend)
  };
}
function hcmErrorInFrontendTerms(error, frontend) {
  const { message, hint } = renameErrorFields(error, frontend);
  return message === error.message && hint === error.hint ? error : new HcmError(error.code, message, hint, error.details, error.mutationOutcome);
}
function errorInFrontendTerms(result, frontend) {
  const steps = result.data?.results;
  if (result.meta.operationId === "runtime.batch" && Array.isArray(steps))
    result = {
      ...result,
      data: {
        ...result.data,
        results: steps.map(
          (step) => step && typeof step === "object" && step.meta ? errorInFrontendTerms(step, frontend) : step
        )
      }
    };
  const checks = result.data?.checks;
  if (result.meta.operationId === "runtime.check" && Array.isArray(checks))
    result = {
      ...result,
      data: {
        ...result.data,
        checks: checks.map(
          (item) => item && typeof item === "object" && typeof item.reason === "string" ? {
            ...item,
            reason: renamed(item.reason, frontend)
          } : item
        )
      }
    };
  const stored = result.data;
  if (typeof stored?.hint === "string")
    result = {
      ...result,
      data: { ...result.data, hint: renamed(stored.hint, frontend) }
    };
  const error = result.error;
  if (!error) return result;
  const { message, hint } = renameErrorFields(error, frontend);
  return {
    ...result,
    error: { ...error, message, ...hint === void 0 ? {} : { hint } }
  };
}

export {
  HcmError,
  inputObject,
  requiredString,
  boundedInteger,
  isSimilarName,
  similarHint,
  MAX_CONFIG_BYTES,
  defaultConfigPath,
  parseConfiguration,
  LOCAL_LIMITS,
  MIN_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MIN_OUTPUT_LIMIT_BYTES,
  MAX_OUTPUT_LIMIT_BYTES,
  loadConfig,
  loadConfigWithDefaults,
  markServedByMcp,
  permissionHint,
  configExample,
  withConnection,
  listConnections,
  updateConnection,
  removeConnection,
  rpcValue,
  WriteOutcome,
  withoutFalseOffset,
  queryPage,
  sameData,
  XmlDocument,
  LibraryReader,
  SchemaReader,
  platformFailure,
  withMcpLocalFileRules,
  readLocalUtf8File,
  saveLocalFile,
  sleepAbortable,
  withRequestSignal,
  HcmServer,
  scriptStoredResultId,
  localOperationFailure,
  readAllStoredJson,
  executeScriptJson,
  fileExistsUrl,
  ServerFiles,
  logEntry,
  isLogTypeName,
  sliceEventsAfterCursorToken,
  buildLogFollowCursor,
  parseLogEvents,
  maxLogTailBytes,
  LogReader,
  isMissingLoadError,
  markMissingObjectMeta,
  isMissingObjectMeta,
  ServerObjects,
  operations,
  operationSpec,
  operationDefinition,
  operationWritesLocalDisk,
  operationMap,
  operationTopic,
  operationSummary,
  operationNotes,
  listHcmOperations,
  describeHcmOperation,
  operationEffect,
  hcmErrorInFrontendTerms,
  errorInFrontendTerms
};
