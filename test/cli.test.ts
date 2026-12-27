import test from "node:test";
import assert from "node:assert/strict";
import { CliInputError, parseArguments, repeatedOption } from "../src/cli/arguments.js";
import { commandInvocation, runCli } from "../src/cli/run.js";
import type { CliDependencies, CliIo, RuntimePort } from "../src/cli/types.js";
import type { ConnectionConfig, OperationDefinition, OperationResult } from "../src/contracts.js";
import { HcmError } from "../src/errors.js";
import { loadConfigWithDefaults, permissionHint } from "../src/config.js";
import { pathToFileURL } from "node:url";
import { describeHcmOperation, listHcmOperations } from "../src/catalog.js";
import { discoverOperations, operationHelp } from "../src/operation-help.js";
import { cliHelp } from "../src/cli/help.js";
import { CLI_COMMANDS, GLOBAL_OPTIONS, type ParseRegistry } from "../src/cli/registry.js";
import { NAMES } from "../src/frontend-names.js";
import { ResultStore } from "../src/results.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { scratchRuntimeDir } from "./fake-server.js";

const config: ConnectionConfig = {
  name: "synthetic",
  baseUrl: "http://example.invalid",
  timeoutMs: 1000,
  maxResponseBytes: 1024,
  outputLimitBytes: 1024,
  runtimeDir: scratchRuntimeDir,
  permissions: { write: false, execute: false },
};
const operation: OperationDefinition = {
  id: "native.lds.loadDoc",
  group: "lds",
  title: "LoadDoc",
  description: "Synthetic",
  effect: "read",
  inputSchema: { type: "object" },
};

function fixture(input = "{}") {
  const state = {
    stdout: "",
    stderr: "",
    closes: 0,
    loads: 0,
    mcpRuns: 0,
    inputReads: 0,
    stdinReads: 0,
    calls: [] as { id: string; args: Record<string, unknown> }[],
    files: new Map<string, string>(),
    filters: [] as unknown[],
  };
  const io: CliIo = {
    writeOut: (text) => {
      state.stdout += text;
    },
    writeError: (text) => {
      state.stderr += text;
    },
    readFile: async () => {
      state.inputReads++;
      return input;
    },
    readStdin: async () => {
      state.stdinReads++;
      return input;
    },
    readBinaryFile: async () => Buffer.from(input, "utf8"),
    readBinaryStdin: async () => Buffer.from(input, "utf8"),
    writeFile: async (path, text) => {
      state.files.set(path, text);
    },
  };
  const runtime: RuntimePort = {
    listOperations: (filter) => {
      state.filters.push(filter);
      return { operations: [operation], total: 1 };
    },
    describe: (id) => {
      if (id !== operation.id) throw new HcmError("UNKNOWN_OPERATION", "Unknown operation.");
      return operation;
    },
    getOperationEffect: () => "read",
    call: async (id, args = {}) => {
      state.calls.push({ id, args });
      return {
        ok: true,
        data: args,
        meta: { operationId: id, connection: config.name, durationMs: 1 },
      };
    },
    close: async () => {
      state.closes++;
    },
  };
  const dependencies: CliDependencies = {
    loadConfiguration: () => {
      state.loads++;
      return config;
    },
    createRuntime: () => runtime,
    runMcp: async () => {
      state.mcpRuns++;
    },
  };
  return { state, io, runtime, dependencies };
}

test("парсер принимает глобальные флаги где угодно и не повторяет в ответе неизвестные секретные аргументы argv", () => {
  assert.deepEqual(parseArguments(["status", "--connection=x", "--json"]).options, {
    connection: "x",
    json: true,
  });
  for (const argv of [
    ["--password=synthetic-secret"],
    ["--config"],
    ["--stdin", "--args", "{}"],
    ["--connection", "x", "--connection", "y"],
    ["--json=true"],
  ]) {
    assert.throws(
      () => parseArguments(argv),
      (error: unknown) =>
        error instanceof CliInputError && !error.message.includes("synthetic-secret"),
    );
  }
  assert.deepEqual(parseArguments(["query", "--", "--literal"]).positionals, [
    "query",
    "--literal",
  ]);
});

const commandCases: {
  argv: string[];
  input?: string;
  id: string;
  args: Record<string, unknown>;
}[] = [
  { argv: ["status"], id: "runtime.status", args: {} },
  { argv: ["server", "info"], id: "server.info", args: {} },
  {
    argv: ["server", "info", "--profile", "web"],
    id: "server.info",
    args: { profile: "web" },
  },
  {
    argv: ["run", "--stdin"],
    input:
      '{"steps":[{"id":"objects.get","args":{"type":"collaborator","id":"1"},"as":"person"},{"id":"objects.patch","args":{"id":{"$ref":"person.data.id"},"patch":{"name":"Changed"}}}],"stopOnError":true}',
    id: "runtime.batch",
    args: {
      steps: [
        { id: "objects.get", args: { type: "collaborator", id: "1" }, as: "person" },
        {
          id: "objects.patch",
          args: { id: { $ref: "person.data.id" }, patch: { name: "Changed" } },
        },
      ],
      stopOnError: true,
    },
  },
  {
    argv: ["api", "call", "native.lds.loadDoc", "--stdin"],
    input: '{"url":"x-local://wt_data/objects/01.xml"}',
    id: "native.lds.loadDoc",
    args: { url: "x-local://wt_data/objects/01.xml" },
  },
  {
    argv: ["query", "(1)", "--limit", "1", "--start-position", "2"],
    id: "runtime.query",
    args: { query: "(1)", limit: 1, startPosition: 2 },
  },
  {
    argv: ["query", "--input-file", "query.xquery"],
    input: "(1)",
    id: "runtime.query",
    args: { query: "(1)" },
  },
  {
    // Windows PowerShell 5.1 и cmd требуют \" внутри аргумента; PowerShell 7 и bash тогда передают и обратные косые черты.
    argv: ["query", "--catalog", "collaborators", "--where", '{\\"code\\":\\"synthetic\\"}'],
    id: "runtime.query",
    args: { catalog: "collaborators", where: { code: "synthetic" } },
  },
  {
    argv: ["rpc", "tools", "get_version", "--args", '[\\"wtv\\"]'],
    id: "rpc.call",
    args: { library: "tools", method: "get_version", arguments: ["wtv"] },
  },
  {
    argv: ["query", "(1)", "--fields", "id,name"],
    id: "runtime.query",
    args: { query: "(1)", fields: ["id", "name"] },
  },
  {
    argv: ["query", "--input-file", "query.json", "--limit", "5"],
    input: ' {"catalog":"collaborators","where":{"code":"synthetic"},"fields":["id"],"limit":10}',
    id: "runtime.query",
    args: { catalog: "collaborators", where: { code: "synthetic" }, fields: ["id"], limit: 5 },
  },
  {
    argv: [
      "query",
      "--catalog",
      "collaborators",
      "--where",
      '{"code":"synthetic"}',
      "--fields",
      "id,fullname",
    ],
    id: "runtime.query",
    args: { catalog: "collaborators", where: { code: "synthetic" }, fields: ["id", "fullname"] },
  },
  {
    argv: ["query", "--catalog", "collaborators", "--order", " fullname, hire_date desc ,"],
    id: "runtime.query",
    args: { catalog: "collaborators", order: ["fullname", "hire_date desc"] },
  },
  // Обёртка npm в PowerShell получает id,fullname без кавычек как массив и склеивает его через пробел.
  {
    argv: ["query", "--catalog", "collaborators", "--fields", "id fullname"],
    id: "runtime.query",
    args: { catalog: "collaborators", fields: ["id", "fullname"] },
  },
  {
    argv: ["query", "--catalog", "collaborators", "--order", "hire_date DESC fullname code asc"],
    id: "runtime.query",
    args: { catalog: "collaborators", order: ["hire_date DESC", "fullname", "code asc"] },
  },
  {
    argv: ["schema", "collaborator", "--origin", "own custom", "--include", "methods"],
    id: "schema.get",
    args: { type: "collaborator", origin: ["own", "custom"], include: ["methods"] },
  },
  {
    argv: ["object", "get", "--ids", "0x8000000000000001 7"],
    id: "objects.get",
    args: { ids: ["0x8000000000000001", "7"] },
  },
  {
    argv: ["object", "get", "0x8000000000000001", "--fields", "id,name"],
    id: "objects.get",
    args: { id: "0x8000000000000001", fields: ["id", "name"] },
  },
  {
    argv: ["object", "get", "7", "--type", "collaborator"],
    id: "objects.get",
    args: { id: "7", type: "collaborator" },
  },
  {
    argv: ["object", "patch", "7", "--args", '{"name":"Changed"}'],
    id: "objects.patch",
    args: { id: "7", patch: { name: "Changed" } },
  },
  {
    argv: ["object", "delete", "7", "--permanent"],
    id: "objects.delete",
    args: { id: "7", permanent: true },
  },
  {
    argv: ["object", "get", "collaborator", "9007199254740993", "--fields", "id,name"],
    id: "objects.get",
    args: { type: "collaborator", id: "9007199254740993", fields: ["id", "name"] },
  },
  {
    argv: ["object", "get", "--id", "0x8000000000000001", "--fields", "id,name"],
    id: "objects.get",
    args: { id: "0x8000000000000001", fields: ["id", "name"] },
  },
  {
    argv: ["object", "get", "--ids", "0x8000000000000001, 7", "--fields", "name"],
    id: "objects.get",
    args: { ids: ["0x8000000000000001", "7"], fields: ["name"] },
  },
  {
    argv: ["object", "get", "--url", "x-local://wt_data/owned.xml", "--type", "collaborator"],
    id: "objects.get",
    args: { url: "x-local://wt_data/owned.xml", type: "collaborator" },
  },
  {
    argv: ["object", "create", "education_mode", "--stdin"],
    input: '{"name":"Synthetic"}',
    id: "objects.create",
    args: { type: "education_mode", data: { name: "Synthetic" } },
  },
  {
    argv: [
      "object",
      "create",
      "education_mode",
      "--stdin",
      "--form-url",
      "x-local://wtv/custom.xmd",
      "--db-name",
      "wt_data",
    ],
    input: '{"name":"Synthetic"}',
    id: "objects.create",
    args: {
      type: "education_mode",
      data: { name: "Synthetic" },
      formUrl: "x-local://wtv/custom.xmd",
      dbName: "wt_data",
    },
  },
  {
    argv: [
      "object",
      "patch",
      "education_mode",
      "1",
      "--args",
      '{"name":"Changed"}',
      "--expected-fingerprint",
      "hash",
      "--preview",
    ],
    id: "objects.patch",
    args: {
      type: "education_mode",
      id: "1",
      patch: { name: "Changed" },
      expectedFingerprint: "hash",
      preview: true,
    },
  },
  {
    argv: ["object", "delete", "education_mode", "1", "--permanent"],
    id: "objects.delete",
    args: { type: "education_mode", id: "1", permanent: true },
  },
  {
    argv: [
      "object",
      "patch",
      "--id",
      "9007199254740993",
      "--type",
      "education_mode",
      "--stdin",
      "--expected-fingerprint",
      "hash",
      "--preview",
    ],
    input: '[{"op":"remove","path":"items[0]"}]',
    id: "objects.patch",
    args: {
      id: "9007199254740993",
      type: "education_mode",
      patch: [{ op: "remove", path: "items[0]" }],
      expectedFingerprint: "hash",
      preview: true,
    },
  },
  {
    argv: ["object", "patch", "--url", "x-local://wt_data/owned.xml", "--input-file", "patch.json"],
    input: '{"name":"Changed"}',
    id: "objects.patch",
    args: { url: "x-local://wt_data/owned.xml", patch: { name: "Changed" } },
  },
  {
    argv: ["object", "delete", "--id", "0x8000000000000001", "--permanent"],
    id: "objects.delete",
    args: { id: "0x8000000000000001", permanent: true },
  },
  {
    argv: [
      "object",
      "delete",
      "--url",
      "x-local://wt_data/owned.xml",
      "--type",
      "education_mode",
      "--permanent",
      "--catalog",
      "education_modes",
    ],
    id: "objects.delete",
    args: {
      url: "x-local://wt_data/owned.xml",
      type: "education_mode",
      permanent: true,
      catalog: "education_modes",
    },
  },
  {
    argv: [
      "object",
      "delete",
      "education_mode",
      "1",
      "--permanent",
      "--catalog",
      "education_modes",
    ],
    id: "objects.delete",
    args: { type: "education_mode", id: "1", permanent: true, catalog: "education_modes" },
  },
  {
    argv: ["doc", "get", "x-local://wt_data/synthetic.xml"],
    id: "native.lds.loadDoc",
    args: { url: "x-local://wt_data/synthetic.xml" },
  },
  {
    argv: [
      "doc",
      "put",
      "x-local://wt_data/synthetic.xml",
      "--args",
      '{"data":"<root/>","neverSaved":true}',
    ],
    id: "native.lds.putDoc",
    args: { data: "<root/>", neverSaved: true, url: "x-local://wt_data/synthetic.xml" },
  },
  {
    argv: ["doc", "delete", "x-local://wt_data/synthetic.xml"],
    id: "native.lds.deleteDoc",
    args: { url: "x-local://wt_data/synthetic.xml" },
  },
  {
    argv: ["files", "list", "x-local://wtv"],
    id: "files.list",
    args: { url: "x-local://wtv" },
  },
  {
    argv: ["files", "exists", "x-local://Share/Папка/📄A%2FB (draft).txt"],
    id: "files.exists",
    args: { url: "x-local://Share/Папка/📄A%2FB (draft).txt" },
  },
  {
    argv: ["files", "exists", "x-local://Share"],
    id: "files.exists",
    args: { url: "x-local://Share" },
  },
  {
    argv: ["files", "exists", "x-local://share/" + "a".repeat(240)],
    id: "files.exists",
    args: { url: "x-local://share/" + "a".repeat(240) },
  },
  {
    argv: ["rpc", "tools", "synthetic_method", "--stdin", "--async"],
    input: '[{"valueType":"integer","lexicalValue":"9007199254740993"}]',
    id: "rpc.call",
    args: {
      library: "tools",
      method: "synthetic_method",
      arguments: [{ valueType: "integer", lexicalValue: "9007199254740993" }],
      async: true,
    },
  },
  {
    argv: [
      "rpc",
      "list",
      "--query",
      "version",
      "--library",
      "tools",
      "--method",
      "get_version",
      "--all",
      "--limit",
      "20",
      "--cursor",
      "2",
    ],
    id: "rpc.list",
    args: {
      query: "version",
      library: "tools",
      method: "get_version",
      all: true,
      limit: 20,
      cursor: 2,
    },
  },
  {
    argv: ["rpc", "describe", "tools.get_version", "--source"],
    id: "rpc.describe",
    args: { targetId: "tools.get_version", source: true },
  },
  {
    argv: ["doc", "put", "x-local://wt_data/synthetic.xml", "--input-file", "document.xml"],
    input: "<root/>",
    id: "native.lds.putDoc",
    args: { data: "<root/>", url: "x-local://wt_data/synthetic.xml" },
  },
  {
    argv: [
      "files",
      "upload",
      "report.txt",
      "--input-file",
      "report.txt",
      "--content-type",
      "text/plain",
    ],
    input: "A",
    id: "web.pages.uploadFile",
    args: {
      filename: "report.txt",
      data: { base64: "QQ==" },
      contentType: "text/plain",
    },
  },
  {
    argv: [
      "file",
      "upload",
      "synthetic.bin",
      "--input-file",
      "resource.bin",
      "--content-type",
      "application/octet-stream",
    ],
    input: "A",
    id: "web.pages.uploadFile",
    args: {
      filename: "synthetic.bin",
      data: { base64: "QQ==" },
      contentType: "application/octet-stream",
    },
  },
  {
    argv: ["object", "patch", "education_mode", "1", "--stdin"],
    input: '[{"op":"remove","path":"items[0]"}]',
    id: "objects.patch",
    args: { type: "education_mode", id: "1", patch: [{ op: "remove", path: "items[0]" }] },
  },
  {
    // Аргументы инструмента MCP в том виде, как агент скопировал бы их в файл.
    argv: ["object", "patch", "education_mode", "1", "--stdin", "--preview"],
    input: '{"patch":{"name":"Changed"},"remove":["comment"]}',
    id: "objects.patch",
    args: {
      type: "education_mode",
      id: "1",
      patch: { name: "Changed" },
      remove: ["comment"],
      preview: true,
    },
  },
  {
    argv: ["object", "patch", "education_mode", "1", "--stdin"],
    input: '{"remove":["comment"]}',
    id: "objects.patch",
    args: { type: "education_mode", id: "1", remove: ["comment"] },
  },
  {
    // Поле документа может называться patch: простое значение — это значение.
    argv: ["object", "patch", "education_mode", "1", "--stdin"],
    input: '{"patch":"v2","name":"Changed"}',
    id: "objects.patch",
    args: { type: "education_mode", id: "1", patch: { patch: "v2", name: "Changed" } },
  },
  {
    argv: ["exec", "--stdin"],
    input: "RESULT=[{value:1}];",
    id: "execute.script",
    args: { code: "RESULT=[{value:1}];" },
  },
  {
    argv: ["exec", "--stdin", "--params", '{\\"ids\\":[\\"0x1\\"]}'],
    input: "RESULT=PARAMS.ids;",
    id: "execute.script",
    args: { code: "RESULT=PARAMS.ids;", params: { ids: ["0x1"] } },
  },
  {
    argv: ["result", "read", "synthetic-result", "--offset", "2", "--limit", "100"],
    id: "results.read",
    args: { resultId: "synthetic-result", offset: 2, limit: 100 },
  },
  {
    argv: ["result", "export", "synthetic-result", "--to", "out.json"],
    id: "results.export",
    args: { resultId: "synthetic-result", path: "out.json", overwrite: false },
  },
  {
    argv: ["result", "read", "synthetic-result", "--format", "json"],
    id: "results.read",
    args: { resultId: "synthetic-result", format: "json" },
  },
  {
    argv: ["result", "read", "synthetic-result", "--offset", "1000000"],
    id: "results.read",
    args: { resultId: "synthetic-result", offset: 1000000 },
  },
  { argv: ["schema", "education_mode"], id: "schema.get", args: { type: "education_mode" } },
  {
    argv: ["schema", "education_mode", "--path", "doc_info", "--deep"],
    id: "schema.get",
    args: { type: "education_mode", path: "doc_info", deep: true },
  },
  {
    argv: [
      "schema",
      "education_mode",
      "--search=name",
      "--path=doc_info",
      "--origin=own,inherited,custom",
      "--kind=9007199254740993",
      "--include=methods",
      "--language=english",
      "--limit=5",
      "--cursor=2",
    ],
    id: "schema.get",
    args: {
      type: "education_mode",
      search: "name",
      path: "doc_info",
      origin: ["own", "inherited", "custom"],
      kind: "9007199254740993",
      include: ["methods"],
      language: "english",
      limit: 5,
      cursor: 2,
    },
  },
  {
    argv: ["types", "--search=collab", "--limit=5", "--cursor=2"],
    id: "schema.types",
    args: { search: "collab", limit: 5, cursor: 2 },
  },
  {
    argv: [
      "logs",
      "list",
      "--type",
      "xhttp",
      "--name-contains",
      "http",
      "--date",
      "2026-09-30",
      "--offset",
      "2",
      "--limit",
      "10",
    ],
    id: "logs.list",
    args: {
      type: "xhttp",
      nameContains: "http",
      startDate: "2026-09-30",
      endDate: "2026-09-30",
      offset: 2,
      limit: 10,
    },
  },
  {
    argv: ["logs", "read", "xhttp_2026-09-30.log", "--full"],
    id: "logs.read",
    args: { file: "xhttp_2026-09-30.log", full: true },
  },
  {
    argv: ["logs", "tail", "xhttp_2026-09-30.log", "--tail-bytes", "65536"],
    id: "logs.read",
    args: { file: "xhttp_2026-09-30.log", tailBytes: 65536 },
  },
  {
    argv: [
      "logs",
      "search",
      "xhttp_2026-09-30.log",
      "--text",
      "frame",
      "--level",
      "error",
      "--context",
      "r2",
      "--offset",
      "10",
      "--limit",
      "20",
      "--expected-fingerprint",
      "synthetic",
    ],
    id: "logs.search",
    args: {
      file: "xhttp_2026-09-30.log",
      text: "frame",
      level: "error",
      context: "r2",
      offset: 10,
      limit: 20,
      expectedFingerprint: "synthetic",
    },
  },
  {
    argv: ["logs", "follow", "xhttp_2026-09-30.log", "--cursor", "opaque", "--tail-bytes", "32768"],
    id: "logs.follow",
    args: { file: "xhttp_2026-09-30.log", cursor: "opaque", tailBytes: 32768 },
  },
];

for (const entry of commandCases)
  test(`команда CLI ${entry.argv.slice(0, 2).join(" ")} собирает один явный вызов и закрывается один раз`, async () => {
    const f = fixture(entry.input);
    const code = await runCli(entry.argv, f.io, f.dependencies);
    assert.equal(code, 0, f.state.stderr);
    assert.deepEqual(f.state.calls, [{ id: entry.id, args: entry.args }]);
    assert.equal(f.state.closes, 1);
    assert.equal(f.state.stderr, "");
    const result = JSON.parse(f.state.stdout) as OperationResult;
    assert.equal(result.ok, true);
    assert.equal(result.meta.operationId, entry.id);
  });

/** Команда, которая должна отвечать без подключения. */
async function offline(argv: string[]) {
  const f = fixture();
  assert.equal(await runCli(argv, f.io, f.dependencies), 0, argv.join(" "));
  assert.equal(f.state.loads, 0);
  assert.equal(f.state.closes, 0);
  assert.equal(f.state.stderr, "");
  return f.state;
}

test("отказ до вызова операции называет команды CLI, а неизвестный ID — как его передали", async () => {
  const f = fixture();
  assert.equal(
    await runCli(["api", "describe", "objects.gett", "--offline"], f.io, f.dependencies),
    1,
  );
  const { error } = JSON.parse(f.state.stderr || f.state.stdout) as OperationResult;
  assert.equal(error?.message, "Операции objects.gett нет.");
  assert.equal(
    error?.hint,
    "Похожие: objects.get, schema.get. Список операций показывает wtctl api list.",
  );
  const overview = JSON.parse((await offline(["api", "list"])).stdout) as OperationResult;
  assert.match((overview.data as { hint: string }).hint, /wtctl api list/);
  assert.match((overview.data as { hint: string }).hint, /wtctl api describe/);
  assert.doesNotMatch((overview.data as { hint: string }).hint, /\bapi\.(?:list|describe)\b/);
  const topic = JSON.parse(
    (await offline(["api", "list", "--topic", "files"])).stdout,
  ) as OperationResult;
  assert.match((topic.data as { hint: string }).hint, /wtctl api describe/);
  assert.doesNotMatch((topic.data as { hint: string }).hint, /\bapi\.describe\b/);
  // HcmError без собственного hint получает запасную подсказку с именем команды CLI.
  const bad = fixture();
  assert.equal(await runCli(["api", "describe", ".", "--offline"], bad.io, bad.dependencies), 1);
  const badResult = JSON.parse(bad.state.stderr || bad.state.stdout) as OperationResult;
  assert.match(badResult.error?.hint ?? "", /wtctl api describe/);
});

test("справка — текст для чтения: группы команд, параметры с короткими именами и точечная справка подкоманд", async () => {
  const top = (await offline([])).stdout;
  assert.equal((await offline(["help"])).stdout, top);
  assert.ok(
    top.startsWith(
      "wtctl [--config ФАЙЛ] [-c ИМЯ] [--format ВИД | --json] КОМАНДА …\n\nПодключение и сервер:\n",
    ),
  );
  for (const heading of [
    "Подключение и сервер:",
    "Данные и схема:",
    "Код и библиотеки:",
    "Файлы и логи:",
    "Настройка и прочее:",
  ]) {
    assert.ok(top.includes(`\n${heading}\n`), heading);
  }
  assert.match(
    top,
    /\n {2}status {6}— Адрес и версия сервера, база данных, пользователь и права подключения.\n {2}check {7}— /,
  );
  assert.match(top, /\n\nПараметры:\n {2}--config ФАЙЛ +— Файл подключений\.\n/);
  assert.match(top, /\n {2}-c, --connection ИМЯ +— Подключение из файла\.\n/);
  assert.match(top, /\n {2}-q, --quiet +— /);
  assert.match(top, /\n {2}-y, --yes +— /);
  assert.match(top, /\n\nАргументы и примеры команды: wtctl help КОМАНДА \[ПОДКОМАНДА\]\.\n/);
  assert.match(top, /help, guide и completion без --json печатают текст/);

  // Одиночная команда: использование, параметры с короткими флагами и заметки без отступа.
  const queryText = (await offline(["query", "--help"])).stdout;
  const query = cliHelp("query") as {
    usage: string[];
    options: Record<string, string>;
    notes: string[];
  };
  assert.ok(queryText.startsWith("wtctl query — Поиск в каталоге; запрос XQuery.\n\n"));
  assert.match(queryText, /\nПараметры:\n/);
  assert.match(queryText, /\n {2}-w, --where УСЛОВИЕ +— /);
  assert.match(queryText, /\n {2}-f, --fields ПОЛЯ +— /);
  assert.match(queryText, /\n {2}-n, --limit N +— /);
  assert.match(queryText, /\n {2}-i, --input-file ФАЙЛ +— /);
  for (const line of [...query.usage.map((u) => `  ${u}`), ...query.notes])
    assert.ok(queryText.split("\n").includes(line), line);

  assert.equal(
    (await offline(["help", "status"])).stdout,
    "wtctl status — Адрес и версия сервера, база данных, пользователь и права подключения.\n\n  wtctl status\n",
  );

  // Обзор команды с подкомандами и точечная справка подкоманды различаются.
  const objectOverview = (await offline(["help", "object"])).stdout;
  assert.match(objectOverview, /\nПодкоманды:\n {2}get +— /);
  assert.match(
    objectOverview,
    /\nПодробности и параметры подкоманды: wtctl help object ПОДКОМАНДА\.\n$/,
  );
  const patchHelp = (await offline(["help", "object", "patch"])).stdout;
  assert.equal((await offline(["object", "patch", "--help"])).stdout, patchHelp);
  assert.equal(
    (await offline(["object", "patch", "0x1", "--preview", "--help"])).stdout,
    patchHelp,
  );
  assert.notEqual(patchHelp, objectOverview);
  assert.ok(patchHelp.startsWith("wtctl object patch — "));
  assert.match(patchHelp, /\nПараметры:\n/);
  assert.match(patchHelp, /\n {2}-i, --input-file ФАЙЛ +— /);
  assert.match(patchHelp, /\n {2}--preview +— /);

  const logsSearchHelp = (await offline(["help", "logs", "search"])).stdout;
  assert.equal((await offline(["logs", "search", "--help"])).stdout, logsSearchHelp);
  assert.notEqual(logsSearchHelp, (await offline(["help", "logs"])).stdout);
  assert.ok(logsSearchHelp.startsWith("wtctl logs search — "));
  assert.match(logsSearchHelp, /\n {2}-n, --limit N +— /);

  // Для rpc list/describe — точечная справка, для прямого вызова — обзор rpc.
  assert.equal(
    (await offline(["rpc", "list", "--help"])).stdout,
    (await offline(["help", "rpc", "list"])).stdout,
  );
  assert.equal(
    (await offline(["rpc", "tools", "get_version", "--help"])).stdout,
    (await offline(["help", "rpc"])).stdout,
  );

  for (const [cmd, sub] of [
    ["config", "set"],
    ["config", "use"],
    ["config", "remove"],
    ["files", "edit"],
    ["object", "edit"],
  ] as const) {
    const subHelp = (await offline(["help", cmd, sub])).stdout;
    assert.match(subHelp, /Общие параметры \(-c, --format, --json, -q, -y\): wtctl help\./);
  }
  assert.match(
    (await offline(["help", "result", "read"])).stdout,
    /Общие параметры \(-c, --json, -o, -q, -y\): wtctl help\./,
  );

  // Параметры, набранные перед --help, относятся к команде; help help — это главная справка.
  assert.equal(
    (await offline(["query", "--catalog", "people", "--help"])).stdout,
    (await offline(["help", "query"])).stdout,
  );
  assert.equal((await offline(["help", "help"])).stdout, top);

  const saved = await offline(["help", "query", "--output", "query.txt"]);
  assert.equal(saved.stdout, "");
  assert.equal(saved.files.get("query.txt"), (await offline(["help", "query"])).stdout);
});

test("JSON в аргументе справка пишет как '{\\\"…\\\"}': так его передают и Windows PowerShell 5.1, и PowerShell 7, и bash", () => {
  const usage = Object.keys(cliHelp().commands as object).flatMap(
    (command) => (cliHelp(command) as { usage: string[] }).usage,
  );
  const inline = usage.flatMap((line) => line.match(/'[[{][^']*'/g) ?? []);
  assert.ok(inline.length >= 5, inline.join(" "));
  for (const json of inline) {
    assert.match(json, /\\"/, json);
    assert.doesNotMatch(json, /(?<!\\)"/, json);
  }
});

test("help --json даёт ту же справку, что и обычный ответ, включая подкоманды", async () => {
  for (const [argv, command, subcommand] of [
    [["--json"], undefined, undefined],
    [["help", "--json"], undefined, undefined],
    [["object", "--help", "--json"], "object", undefined],
    [["object", "patch", "--help", "--json"], "object", "patch"],
    [["help", "object", "patch", "--json"], "object", "patch"],
  ] as const) {
    const result = JSON.parse((await offline([...argv])).stdout) as OperationResult;
    assert.equal(result.ok, true);
    assert.equal(result.meta.operationId, "cli.help");
    assert.deepEqual(result.data, cliHelp(command, subcommand));
  }
  const topJson = JSON.parse((await offline(["help", "--json"])).stdout) as OperationResult;
  const options = (topJson.data as { options: Record<string, string> }).options;
  for (const legacyKey of [
    "--config ФАЙЛ",
    "--connection ИМЯ",
    "--input-file ФАЙЛ | --stdin | --args JSON",
    "--output ФАЙЛ",
    "--json",
    "--password-stdin",
  ]) {
    assert.equal(typeof options[legacyKey], "string", legacyKey);
  }
});

test("config example не требует runtime и настроек и содержит только ссылки на переменные окружения", async () => {
  const { stdout } = await offline(["config", "example"]);
  assert.equal(JSON.parse(stdout).ok, true);
  assert.match(stdout, /WTCTL_PASSWORD/);
  assert.doesNotMatch(stdout, /"password":/);
});

test("--order сортирует поиск по каталогу; с текстом XQuery он отклоняется, и ответ говорит, что писать", async () => {
  const io = fixture('{"catalog":"collaborators","order":["fullname","hire_date desc"]}').io;
  const file = await commandInvocation(parseArguments(["query", "--input-file", "q.json"]), io);
  assert.deepEqual(file.args, { catalog: "collaborators", order: ["fullname", "hire_date desc"] });
  const both = await commandInvocation(
    parseArguments(["query", "--input-file", "q.json", "--order", "code"]),
    io,
  );
  assert.deepEqual(both.args, { catalog: "collaborators", order: ["code"] });

  for (const [argv, input] of [
    [["query", "for $e in collaborators return $e", "--order", "fullname"], "{}"],
    [["query", "--input-file", "q.xquery", "--order", "fullname"], "for $e in groups return $e"],
    [["query", "--input-file", "q.json", "--order", "fullname"], '{"query":"(1)"}'],
  ] as const) {
    const f = fixture(input);
    assert.equal(await runCli([...argv], f.io, f.dependencies), 2, argv.join(" "));
    assert.equal(f.state.loads, 0);
    assert.equal(
      JSON.parse(f.state.stderr).error.message,
      "--order работает с каталогом (аргументом или --catalog); в тексте XQuery сортировку пишут сами: order by $e/поле",
    );
  }
});

test("обзор api работает без настроек подключения и сохраняет точные описания операций и фильтры страниц", async () => {
  const f = fixture();
  f.dependencies.loadConfiguration = () => {
    f.state.loads++;
    throw new HcmError("NOT_CONFIGURED", "Подключение не настроено.");
  };
  assert.equal(
    await runCli(
      [
        "api",
        "list",
        "--effect",
        "read",
        "--query",
        "loadDoc",
        "--group",
        "lds",
        "--cursor",
        "0",
        "--limit",
        "20",
      ],
      f.io,
      f.dependencies,
    ),
    0,
  );
  const listed = JSON.parse(f.state.stdout);
  assert.equal(listed.ok, true);
  assert.equal(listed.meta.connection, "unselected");
  assert.ok(
    listed.data.operations.some((item: { id: string }) => item.id === "native.lds.loadDoc"),
  );
  assert.equal(f.state.loads, 0);
  assert.equal(f.state.calls.length, 0);

  const g = fixture();
  g.dependencies.loadConfiguration = () => {
    g.state.loads++;
    throw new HcmError("NOT_CONFIGURED", "Подключение не настроено.");
  };
  assert.equal(await runCli(["api", "describe", "objects.get"], g.io, g.dependencies), 0);
  assert.deepEqual(
    JSON.parse(g.state.stdout).data,
    operationHelp(describeHcmOperation("objects.get")),
  );
  assert.equal(g.state.loads, 0);

  // wtctl schema принимает --url вместо или вместе с позиционным типом.
  const byUrl = await commandInvocation(
    parseArguments(["schema", "--url", "x-local://wtv/wtv_collaborator.xmd", "--deep"]),
    f.io,
  );
  assert.deepEqual(byUrl, {
    operationId: "schema.get",
    args: { url: "x-local://wtv/wtv_collaborator.xmd", deep: true },
  });
  const byBoth = await commandInvocation(
    parseArguments(["schema", "collaborator", "--url", "x-local://wtv/wtv_collaborator.xmd"]),
    f.io,
  );
  assert.deepEqual(byBoth, {
    operationId: "schema.get",
    args: { type: "collaborator", url: "x-local://wtv/wtv_collaborator.xmd" },
  });
  await assert.rejects(commandInvocation(parseArguments(["schema"]), f.io), CliInputError);
  await assert.rejects(commandInvocation(parseArguments(["schema", ""]), f.io), CliInputError);
  await assert.rejects(
    commandInvocation(parseArguments(["schema", "--url", "   "]), f.io),
    CliInputError,
  );
  assert.throws(() => parseArguments(["result", "read", "--result-id", "abc"]), CliInputError);
});

test("обзор с --offline читает точные метаданные из пакета без настроек и учётных данных", async () => {
  for (const action of ["list", "describe"] as const) {
    const f = fixture();
    let creations = 0;
    f.dependencies.loadConfiguration = () => {
      f.state.loads++;
      throw new HcmError("INVALID_CONFIG", "Synthetic profile password is unavailable.");
    };
    f.dependencies.createRuntime = () => {
      creations++;
      return f.runtime;
    };
    const command =
      action === "describe"
        ? ["api", "describe", operation.id]
        : ["api", "list", "--query", operation.id, "--effect", "read", "--limit", "1"];
    assert.equal(
      await runCli(
        [
          ...command,
          "--offline",
          "--config",
          "synthetic-missing-profile.json",
          "--connection",
          "unavailable",
        ],
        f.io,
        f.dependencies,
      ),
      0,
    );
    const result = JSON.parse(f.state.stdout);
    assert.equal(result.ok, true);
    assert.deepEqual(result.meta, {
      operationId: `api.${action}`,
      connection: "unselected",
      durationMs: 0,
    });
    if (action === "describe")
      assert.deepEqual(result.data, operationHelp(describeHcmOperation(operation.id)));
    else {
      assert.equal(result.data.operations.length, 1);
      assert.equal(result.data.operations[0].id, operation.id);
      assert.equal(result.data.operations[0].effect, "read");
      assert.equal(result.data.operations[0].inputSchema, undefined);
      assert.ok(result.data.total >= 1);
    }
    assert.equal(f.state.inputReads, 0);
    assert.equal(f.state.stdinReads, 0);
    assert.equal(f.state.loads, 0);
    assert.equal(creations, 0);
    assert.equal(f.state.closes, 0);
    assert.equal(f.state.calls.length, 0);
    assert.equal(f.state.filters.length, 0);
    assert.equal(f.state.stderr, "");
  }
});

test("обзор с --offline сохраняет разбивку на страницы и общий вид ответа в файле вывода", async () => {
  const expected = listHcmOperations({ limit: 6 }).operations.map((item) => item.id);
  assert.equal(expected.length, 6);
  const visited: string[] = [];
  for (const cursor of [0, 3]) {
    const f = fixture();
    f.dependencies.loadConfiguration = () => {
      f.state.loads++;
      throw new HcmError("INVALID_CONFIG", "Synthetic profile password is unavailable.");
    };
    assert.equal(
      await runCli(
        [
          "api",
          "list",
          "--offline",
          "--json",
          "--cursor",
          String(cursor),
          "--limit",
          "3",
          "--output",
          "offline-result.json",
        ],
        f.io,
        f.dependencies,
      ),
      0,
    );
    const saved = JSON.parse(f.state.files.get("offline-result.json")!);
    assert.equal(saved.ok, true);
    assert.equal(saved.meta.operationId, "api.list");
    assert.equal(saved.meta.connection, "unselected");
    assert.equal(saved.data.nextCursor, cursor + 3);
    assert.equal(saved.data.operations.length, 3);
    visited.push(...saved.data.operations.map((item: { id: string }) => item.id));
    const receipt = JSON.parse(f.state.stdout);
    assert.deepEqual(receipt.data, { saved: true, output: "offline-result.json" });
    assert.deepEqual(receipt.meta, saved.meta);
    assert.equal(f.state.loads, 0);
    assert.equal(f.state.closes, 0);
    assert.equal(f.state.calls.length, 0);
    assert.equal(f.state.filters.length, 0);
    assert.equal(f.state.stderr, "");
  }
  assert.deepEqual(visited, expected);
  assert.equal(new Set(visited).size, 6);
});

test("--offline отклоняет несовместимые команды, ввод и пароль до локального ввода-вывода", async () => {
  const cases = [
    ["api", "list", "--offline", "--password-stdin"],
    ["api", "describe", operation.id, "--offline", "--password-stdin"],
    ["api", "list", "--offline", "--stdin"],
    ["api", "describe", operation.id, "--offline", "--input-file", "unused.json"],
    ["api", "list", "--offline", "--args", "{}"],
    ["api", "list", "--offline", "--limit", "0"],
    ["api", "list", "--offline", "--cursor", "not-a-number"],
    ["api", "list", "--offline=true"],
    ["status", "--offline"],
    ["api", "call", operation.id, "--offline", "--args", "{}"],
    ["mcp", "--offline"],
  ];
  for (const command of cases) {
    const f = fixture("synthetic-password\n");
    let creations = 0;
    f.dependencies.createRuntime = () => {
      creations++;
      return f.runtime;
    };
    assert.equal(await runCli(command, f.io, f.dependencies), 2, command.join(" "));
    assert.equal(f.state.inputReads, 0);
    assert.equal(f.state.stdinReads, 0);
    assert.equal(f.state.loads, 0);
    assert.equal(creations, 0);
    assert.equal(f.state.closes, 0);
    assert.equal(f.state.calls.length, 0);
    assert.equal(f.state.filters.length, 0);
    assert.equal(f.state.stdout, "");
    assert.equal(JSON.parse(f.state.stderr).error.code, "cli.invalid_input");
  }
});

test("компактный обзор проходит каждую операцию по страницам один раз, не встраивая огромные схемы", async () => {
  const all = listHcmOperations({ limit: 1000 });
  const visited: string[] = [];
  let cursor = 0;
  for (let pageNumber = 0; pageNumber < 20; pageNumber++) {
    const f = fixture();
    assert.equal(
      await runCli(
        ["api", "list", "--limit", "100", "--cursor", String(cursor)],
        f.io,
        f.dependencies,
      ),
      0,
    );
    assert.ok(Buffer.byteLength(f.state.stdout) < 16500);
    const page = JSON.parse(f.state.stdout).data as {
      operations: { id: string; inputSchema?: unknown }[];
      total: number;
      nextCursor?: number;
    };
    assert.equal(page.total, all.total);
    assert.ok(page.operations.length > 0);
    for (const card of page.operations) {
      assert.equal(card.inputSchema, undefined);
      visited.push(card.id);
    }
    if (page.nextCursor === undefined) break;
    assert.equal(page.nextCursor, cursor + page.operations.length);
    cursor = page.nextCursor;
  }
  assert.deepEqual(
    visited,
    all.operations.map((item) => item.id),
  );
  // Проверка обрезки страниц на подставных длинных описаниях с гигантской схемой.
  const definitions: OperationDefinition[] = Array.from({ length: 80 }, (_, index) => ({
    ...operation,
    id: "native.synthetic.read_" + index,
    title: "Synthetic operation " + index,
    description: "Проверенный договор операции. ".repeat(100),
    inputSchema: {
      type: "object",
      properties: { value: { const: "synthetic-schema-only-".repeat(10000) } },
    },
  }));
  const synthetic = discoverOperations(
    (filter) => ({
      operations: definitions.slice(
        filter?.cursor ?? 0,
        (filter?.cursor ?? 0) + (filter?.limit ?? 30),
      ),
      total: definitions.length,
    }),
    { limit: 100, cursor: 0 },
  );
  assert.ok(Buffer.byteLength(JSON.stringify(synthetic)) < 16500);
  assert.doesNotMatch(JSON.stringify(synthetic), /synthetic-schema-only/);
});

test("неверные фильтры api list отказывают до пароля, настроек и runtime", async () => {
  const cases = [
    ["--effect", "not-an-effect"],
    ["--cursor", "not-a-number"],
    ["--cursor", "-1"],
    ["--cursor", "9007199254740992"],
    ["--limit", "not-a-number"],
    ["--limit", "0"],
    ["--limit", "101"],
  ];
  for (const filter of cases) {
    const f = fixture("synthetic-password\n");
    let creations = 0;
    const createRuntime = f.dependencies.createRuntime;
    f.dependencies.createRuntime = (configuration) => {
      creations++;
      return createRuntime(configuration);
    };
    assert.equal(
      await runCli(["api", "list", ...filter, "--password-stdin"], f.io, f.dependencies),
      2,
      filter.join(" "),
    );
    assert.equal(f.state.stdinReads, 0);
    assert.equal(f.state.loads, 0);
    assert.equal(creations, 0);
    assert.equal(f.state.closes, 0);
    assert.equal(f.state.calls.length, 0);
    assert.equal(f.state.filters.length, 0);
    assert.equal(f.state.stdout, "");
    assert.equal(JSON.parse(f.state.stderr).error.code, "cli.invalid_input");
  }
});

test("неверные команда, ввод и пределы отказывают до настроек и сети", async () => {
  const cases = [
    ["unknown"],
    ["status", "extra"],
    ["server"],
    ["server", "unknown"],
    ["server", "info", "extra"],
    ["server", "info", "--profile", "legacy"],
    ["server", "info", "--profile"],
    ["server", "info", "--args", "{}"],
    ["query"],
    ["query", "(1)", "--limit", "1001"],
    ["query", "(1)", "--stdin"],
    ["query", "(1)", "--catalog", "c"],
    ["query", "(1)", "--where", "{}"],
    ["types", "--deep"],
    ["types", "--limit", "1001"],
    ["schema", "collaborator", "--limit", "1001"],
    ["object", "create", "education_mode", "--stdin"],
    ["object", "patch", "education_mode", "1"],
    ["object", "delete", "education_mode", "1", "--stdin"],
    ["object", "delete", "education_mode", "1"],
    ["object", "get"],
    ["object", "get", "a", "b", "c"],
    ["object", "get", "7", "--id", "7"],
    ["object", "get", "", "7"],
    ["object", "get", "collaborator", "0xZZ"],
    ["object", "delete", "--url", "x-local://wt_data/owned.xml", "--id", "7", "--permanent"],
    ["rpc", "tools"],
    ["exec"],
    ["result", "write", "id"],
    ["mcp", "--output", "out.json"],
    ["mcp", "--password-stdin"],
    ["status", "--password-stdin", "--stdin"],
    ["help", "--password-stdin"],
    ["version", "--password-stdin"],
    ["guide", "--password-stdin"],
    ["config", "path", "--password-stdin"],
    ["run"],
    ["result", "read", "id", "--format", "xml"],
    ["result", "read", "id", "--limit", "65537"],
    ["file", "upload"],
    ["file", "upload", "--name", "synthetic.bin"],
    ["file", "upload", "--stdin"],
    ["file", "upload", "synthetic.bin", "--args", "{}"],
    ["file", "get", "synthetic.bin", "--content-type", "text/plain"],
    ["rpc", "describe"],
    ["rpc", "describe", "tools.get_version", "--args", "[]"],
    ["rpc", "list", "--source"],
    ["rpc", "list", "--limit", "101"],
    ["rpc", "list", "--stdin"],
    ["logs"],
    ["logs", "unknown"],
    ["logs", "read"],
    ["logs", "read", "x.log", "--full", "--tail-bytes", "1"],
    ["logs", "tail", "x.log", "--full"],
    ["logs", "search", "x.log", "--level", "fatal"],
    ["logs", "list", "--date", "2026-09-30", "--start-date", "2026-09-01"],
    ["logs", "follow", "x.log", "--tail-bytes", "0"],
  ];
  for (const argv of cases) {
    const f = fixture("[]");
    assert.equal(await runCli(argv, f.io, f.dependencies), 2, argv.join(" "));
    assert.equal(f.state.loads, 0);
    assert.equal(f.state.calls.length, 0);
    assert.equal(f.state.stdout, "");
    assert.equal(JSON.parse(f.state.stderr).error.code, "cli.invalid_input");
  }
  // Параметр, которого команда не принимает, назван, и приведена справка со списком принимаемых.
  const named = fixture("[]");
  await runCli(["schema", "--type", "collaborator", "--deep"], named.io, named.dependencies);
  const refusal = JSON.parse(named.state.stderr).error;
  assert.equal(refusal.message, "Команда schema не принимает: --type.");
  assert.equal(refusal.hint, "Справка: wtctl help schema.");
});

/** Отказ файловой системы, как его бросает чтение файла в Node.js. */
const failure = (code: string, syscall: string) =>
  Object.assign(new Error(code), { code, syscall });

/** io, у которого чтение любого файла бросает error. */
function failingReads(f: ReturnType<typeof fixture>, error: unknown): CliIo {
  const reject = async (): Promise<never> => {
    throw error;
  };
  return { ...f.io, readFile: reject, readBinaryFile: reject };
}

test("файл ввода, который не открылся, — ошибка аргументов с путём к нему", async () => {
  const cases = [
    [
      ["exec", "--input-file", "absent.js"],
      failure("ENOENT", "open"),
      "Файл из --input-file не найден",
    ],
    [
      ["exec", "RESULT = [1]", "--params-file", "absent.json"],
      failure("ENOENT", "open"),
      "Файл из --params-file не найден",
    ],
    [
      ["file", "upload", "a.bin", "--input-file", "folder"],
      failure("EISDIR", "read"),
      "В --input-file указана папка, а нужен файл",
    ],
    [
      ["object", "create", "group", "--input-file", "locked.json"],
      failure("EACCES", "open"),
      "Файл из --input-file не открывается для чтения",
    ],
  ] as const;
  for (const [argv, error, message] of cases) {
    const f = fixture();
    assert.equal(await runCli(argv, failingReads(f, error), f.dependencies), 2, argv.join(" "));
    assert.equal(f.state.loads, 0);
    const refusal = JSON.parse(f.state.stderr).error;
    assert.equal(refusal.code, "cli.invalid_input");
    assert.equal(refusal.message, `${message}: ${resolve(argv.at(-1)!)}.`);
  }
  // Отказ самого чтения, не файловой системы, приходит как есть.
  const text = fixture();
  const io = failingReads(text, new CliInputError("Ввод должен быть текстом UTF-8."));
  assert.equal(await runCli(["exec", "--input-file", "cp1251.js"], io, text.dependencies), 2);
  assert.equal(JSON.parse(text.state.stderr).error.message, "Ввод должен быть текстом UTF-8.");
});

test("config init и config path отличают файл, которого нет, от файла, который не читается", async () => {
  const init = fixture();
  const argv = ["config", "init", "--config", "folder", "--url", "http://localhost:8088"];
  argv.push("--username", "admin", "--password-env", "SYNTHETIC_PASSWORD");
  const io = failingReads(init, failure("EISDIR", "read"));
  assert.equal(await runCli(argv, io, init.dependencies), 2);
  assert.equal(
    JSON.parse(init.state.stderr).error.message,
    `Файл подключений не открывается для чтения: ${resolve("folder")}.`,
  );
  assert.equal(init.state.files.size, 0);
  for (const [code, exists] of [
    ["ENOENT", false],
    ["EACCES", true],
  ] as const) {
    const f = fixture();
    const reads = failingReads(f, failure(code, "open"));
    assert.equal(await runCli(["config", "path", "--config", "c.json"], reads, f.dependencies), 0);
    assert.equal(JSON.parse(f.state.stdout).data.exists, exists, code);
  }
});

/** Ошибка аргументов: код 2 до настроек, в stderr нет значений из argv. */
async function refuse(argv: string[]) {
  const f = fixture();
  assert.equal(await runCli(argv, f.io, f.dependencies), 2, argv.join(" "));
  assert.equal(f.state.loads, 0, argv.join(" "));
  assert.doesNotMatch(f.state.stderr, /synthetic-secret/);
  const { error } = JSON.parse(f.state.stderr) as {
    error: { code: string; message: string; hint?: string };
  };
  assert.equal(error.code, "cli.invalid_input");
  return error;
}

test("ошибка разбора называет неизвестный флаг без значения, похожий настоящий и справку команды", async () => {
  const typo = await refuse(["query", "--catalog", "groups", "--feilds=synthetic-secret"]);
  assert.equal(typo.message, "Неизвестный флаг --feilds.");
  assert.equal(typo.hint, "Похожий: --fields. Справка: wtctl help query.");
  // Пароль в argv назван по имени флага, о паролях подсказка есть только здесь.
  const secret = await refuse(["--connection", "x", "status", "--password", "synthetic-secret"]);
  assert.equal(secret.message, "Неизвестный флаг --password.");
  assert.match(
    secret.hint!,
    /^Пароль в командной строке не принимается: .+ Справка: wtctl help status\.$/,
  );
  assert.doesNotMatch(typo.hint!, /Пароль/);
  // То, что не похоже на имя флага, не печатается.
  for (const odd of ["--synthetic-secret!", "--a3f9c07e1b"]) {
    const error = await refuse(["status", odd]);
    assert.equal(error.message, "Неизвестный флаг.");
    assert.equal(error.hint, "Справка: wtctl help status.");
  }
  assert.doesNotMatch((await refuse(["query", "--author"])).hint!, /Пароль/);

  const remove = await refuse(["object", "delete", "0x1"]);
  assert.equal(
    remove.hint,
    "Корзины нет: удалённый объект не вернуть. Справка: wtctl help object.",
  );
  const get = await refuse(["object", "get"]);
  assert.equal(get.message, "Не задан объект: ID, ТИП ID, --id ID или --url АДРЕС.");
  assert.equal(get.hint, "Справка: wtctl help object.");
  const both = await refuse(["query", "for $e in groups return $e", "--catalog", "groups"]);
  assert.equal(both.message, "Задан и текст XQuery, и --catalog: нужно что-то одно.");
  assert.equal((await refuse(["unknown"])).hint, "Справка: wtctl help.");
});

test("пропущенная и неизвестная команда названа так, как её набрали, а вложенные перечислены, как в справке", async () => {
  const usage = (command: string) => (cliHelp(command) as { usage: string[] }).usage;
  // Вложенная команда — второе слово строки usage: wtctl server info.
  const nested = Object.keys(cliHelp().commands as object).filter((command) =>
    usage(command).some((line) => /^[a-z]+$/.test(line.split(" ")[2] ?? "")),
  );
  for (const command of nested) {
    const missing = await refuse([command]);
    const [, list, call = ""] =
      new RegExp(`^Не указана команда после wtctl ${command}: есть (.+?)( или вызов .+)?\\.$`).exec(
        missing.message,
      ) ?? [];
    assert.ok(list, missing.message);
    // Вложенная команда проверяется раньше числа аргументов: result foo тоже о команде.
    const unknown = await refuse([command, "foo"]);
    assert.equal(unknown.message, `Команды wtctl ${command} foo нет: есть ${list}${call}.`);
    for (const { hint } of [missing, unknown])
      assert.equal(hint, `Справка: wtctl help ${command}.`);
    // Список — вторые слова строк usage по порядку; строки с другим словом бывают только у вызова.
    const names = list.split(", ");
    const words = new Set(usage(command).map((line) => line.split(" ")[2]!));
    assert.deepEqual(
      [...words].filter((word) => names.includes(word)),
      names,
      command,
    );
    assert.equal(words.size > names.length, call !== "", command);
    for (const name of names) {
      const f = fixture();
      await runCli([command, name], f.io, f.dependencies);
      assert.doesNotMatch(f.state.stderr, /Не указана команда|Команды wtctl/, `${command} ${name}`);
    }
  }
  assert.equal(
    (await refuse(["rpc", "foo"])).message,
    "Команды wtctl rpc foo нет: есть list, describe или вызов БИБЛИОТЕКА ФУНКЦИЯ.",
  );
  // То, что не похоже на имя команды, не печатается: в argv может оказаться пароль.
  assert.equal(
    (await refuse(["--password-stdin", "synthetic-secret-1", "status"])).message,
    "Неизвестная команда.",
  );
  for (const odd of ["synthetic-secret-1", ""])
    assert.equal(
      (await refuse(["server", odd])).message,
      "Неизвестная команда после wtctl server: есть info.",
    );

  // help с неизвестной командой — тот же отказ; унаследованное каждым объектом имя — не команда.
  for (const argv of [
    ["srever"],
    ["help", "srever"],
    ["srever", "--help"],
    ["help", "srever", "--json"],
  ]) {
    const typo = await refuse(argv);
    assert.equal(typo.message, "Команды wtctl srever нет.", argv.join(" "));
    assert.equal(typo.hint, "Похожие: server. Справка: wtctl help.", argv.join(" "));
  }
  assert.equal((await refuse(["zzz"])).hint, "Справка: wtctl help.");
  assert.equal((await refuse(["help", "constructor"])).message, "Команды wtctl constructor нет.");
});

test("неверный синтаксис files exists и неверные URL отказывают до ввода, пароля, настроек и runtime", async () => {
  const validUrl = "x-local://share/owned.txt";
  const invalidUrls = [
    "",
    " ",
    "x-local://",
    "x-local:///path",
    "x-local:// /path",
    "X-local://share/path",
    "x-local://user@share/path",
    "x-local://share:42/path",
    "x-local://share/path?query=1",
    "x-local://share/path#fragment",
    "x-local://share\\path",
    "x-local://share/line\nbreak",
    "x-local://share/\0",
    "x-local://share/\uD800",
    "x-local://share/\uFFFE",
    "x-local://share/\uFFFF",
    "x-local://" + "a".repeat(247),
    "http://example.invalid/resource",
    "x-db-obj://wt_data/1.xml",
    "x-app://wtv/resource",
    "C:\\resource.txt",
    "relative/path",
  ];
  const cases = [
    ["files"],
    ["files", "write", validUrl],
    ["files", "exists"],
    ["files", "exists", validUrl, "extra"],
    ["files", "exists", validUrl, "--profile", "native"],
    ["files", "exists", validUrl, "--url", validUrl],
    ["files", "exists", validUrl, "--args", "{}"],
    ["files", "exists", validUrl, "--input-file", "input.json"],
    ["files", "exists", validUrl, "--stdin"],
    ["files", "exists", validUrl, "--permanent"],
    ...invalidUrls.map((url) => ["files", "exists", url]),
  ];
  for (const command of cases) {
    const f = fixture("Must not be read");
    assert.equal(
      await runCli([...command, "--password-stdin"], f.io, f.dependencies),
      2,
      JSON.stringify(command),
    );
    assert.equal(f.state.inputReads, 0);
    assert.equal(f.state.stdinReads, 0);
    assert.equal(f.state.loads, 0);
    assert.equal(f.state.calls.length, 0);
    assert.equal(f.state.closes, 0);
    assert.equal(f.state.stdout, "");
    assert.equal(JSON.parse(f.state.stderr).error.code, "cli.invalid_input");
  }
});

test("неверные цели объекта отказывают до ввода операции, пароля, настроек и runtime", async () => {
  const invalidTargets = [
    [],
    ["education_mode"],
    ["x-local://wt_data/owned.xml"],
    ["--type", "education_mode"],
    ["--id", "1", "--url", "x-local://wt_data/owned.xml"],
    ["education_mode", "--id", "1"],
    ["education_mode", "1", "--type", "education_mode"],
    ["education_mode", "1", "--id", "1"],
    ["education_mode", "1", "--url", "x-local://wt_data/owned.xml"],
    ["--url", "x-local://wt_data/owned.xml", "extra"],
    ["education_mode", "1", "extra"],
    ["--id", " "],
    ["--url", "\t"],
    ["--id", "1", "--type", " "],
    ["--id=1", "--id", "1"],
    ["--url"],
    ["--id="],
  ];
  const cases: string[][] = [];
  for (const action of ["get", "patch", "delete"])
    for (const target of invalidTargets)
      cases.push([
        "object",
        action,
        ...target,
        ...(action === "patch" ? ["--input-file", "patch.json"] : []),
        ...(action === "delete" ? ["--permanent"] : []),
        "--password-stdin",
      ]);
  for (const addressing of [
    ["--id", "1"],
    ["--url", "x-local://wt_data/owned.xml"],
  ])
    cases.push(["object", "delete", ...addressing, "--password-stdin"]);
  for (const option of ["--id", "--url", "--type"])
    cases.push([
      "object",
      "create",
      "education_mode",
      option,
      "1",
      "--input-file",
      "object.json",
      "--password-stdin",
    ]);
  for (const argv of cases) {
    const f = fixture('{"name":"Must not be read"}');
    assert.equal(await runCli(argv, f.io, f.dependencies), 2, argv.join(" "));
    assert.equal(f.state.inputReads, 0);
    assert.equal(f.state.stdinReads, 0);
    assert.equal(f.state.loads, 0);
    assert.equal(f.state.calls.length, 0);
    assert.equal(f.state.closes, 0);
    assert.equal(f.state.stdout, "");
    assert.equal(JSON.parse(f.state.stderr).error.code, "cli.invalid_input");
  }
});

test("ошибки runtime структурированы, а закрытие происходит один раз; неизвестные ошибки не показывают подробностей", async () => {
  const f = fixture();
  f.runtime.call = async () => {
    throw new Error("synthetic-private-detail");
  };
  assert.equal(await runCli(["status"], f.io, f.dependencies), 1);
  assert.equal(f.state.closes, 1);
  assert.doesNotMatch(f.state.stderr, /synthetic-private-detail/);
  const g = fixture();
  g.runtime.close = async () => {
    g.state.closes++;
    throw new Error("synthetic-private-detail");
  };
  assert.equal(await runCli(["status"], g.io, g.dependencies), 1);
  assert.equal(g.state.closes, 1);
  const cleanupResult = JSON.parse(g.state.stdout) as OperationResult;
  assert.equal(cleanupResult.error?.code, "cli.cleanup_failed");
  assert.equal(cleanupResult.error?.retryable, false);
  assert.equal(cleanupResult.meta.cleanupFailed, true);
  assert.equal(cleanupResult.meta.operationId, "runtime.status");
  assert.deepEqual(cleanupResult.data, {});
  const h = fixture();
  h.runtime.call = async () => ({
    ok: false,
    error: {
      code: "WRITE_INDETERMINATE",
      message: "Check state.",
      mutationOutcome: "indeterminate",
    },
    meta: { operationId: "objects.create", connection: config.name, durationMs: 1 },
  });
  assert.equal(await runCli(["status"], h.io, h.dependencies), 1);
  assert.equal(JSON.parse(h.state.stdout).error.mutationOutcome, "indeterminate");
  assert.equal(h.state.closes, 1);
});

test("файл вывода получает полный результат, а в stdout — только одна сводка", async () => {
  const f = fixture();
  assert.equal(await runCli(["status", "--output", "result.json"], f.io, f.dependencies), 0);
  assert.equal(f.state.files.size, 1);
  assert.equal(JSON.parse(f.state.files.get("result.json")!).meta.operationId, "runtime.status");
  assert.deepEqual(JSON.parse(f.state.stdout).data, { saved: true, output: "result.json" });
  const g = fixture();
  const failed: OperationResult = {
    ok: false,
    data: { completed: 1 },
    error: {
      code: "BATCH_FAILED",
      message: "Inspect saved partial results.",
      mutationOutcome: "indeterminate",
    },
    meta: { operationId: "runtime.batch", connection: config.name, durationMs: 1 },
  };
  g.runtime.call = async () => failed;
  assert.equal(await runCli(["status", "--output", "partial.json"], g.io, g.dependencies), 1);
  const receipt = JSON.parse(g.state.stdout) as OperationResult;
  assert.deepEqual(receipt.error, failed.error);
  assert.deepEqual(receipt.data, { saved: true, output: "partial.json" });
  assert.deepEqual(JSON.parse(g.state.files.get("partial.json")!), failed);
});

test("--output не пишет файл, если команда остановилась до операции: неверные аргументы или настройки подключения", async () => {
  const f = fixture();
  assert.equal(await runCli(["status", "extra", "--output", "o.json"], f.io, f.dependencies), 2);
  assert.equal(JSON.parse(f.state.stderr).error.code, "cli.invalid_input");
  const g = fixture();
  g.dependencies.loadConfiguration = () => {
    throw new HcmError("INVALID_CONFIG", "Synthetic: no such connection.");
  };
  assert.equal(await runCli(["status", "--output", "o.json"], g.io, g.dependencies), 1);
  assert.equal(JSON.parse(g.state.stderr).error.code, "INVALID_CONFIG");
  for (const { state } of [f, g]) {
    assert.equal(state.files.size, 0);
    assert.equal(state.stdout, "");
  }
});

test("сохранённый результат даёт код 3, а --output пишет полный ответ потоком и при сбое файла сохраняет ссылку без повтора", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hcm-cli-export-"));
  try {
    const f = fixture(),
      store = new ResultStore({ ...config, runtimeDir: directory });
    const data = ["😀large".repeat(10000)],
      stored = await store.put(data);
    const base = await f.runtime.call("runtime.status");
    const meta = { ...base.meta, truncated: true, resultId: stored.resultId };
    const result = { ...base, data: { resultId: stored.resultId }, meta };
    let calls = 0;
    f.dependencies.createRuntime = () => ({
      ...f.runtime,
      results: store,
      call: async () => {
        calls++;
        return result;
      },
    });
    // Без --output ответ сохранён не целиком: код 3, а stdout прежний, с ok:true.
    assert.equal(await runCli(["status"], f.io, f.dependencies), 3);
    assert.deepEqual(JSON.parse(f.state.stdout), result);
    f.state.stdout = "";
    const path = join(directory, "nested", "out.json");
    assert.equal(await runCli(["status", "--output", path], f.io, f.dependencies), 0);
    const saved = JSON.parse(await readFile(path, "utf8"));
    assert.deepEqual(saved, { ...base, data, meta: { ...base.meta, resultId: stored.resultId } });
    assert.equal(JSON.parse(f.state.stdout).data.bytes, Buffer.byteLength(await readFile(path)));
    assert.equal(JSON.parse(f.state.stdout).data.output, path);
    // Файл целиком: сводка хранит имя локальной копии и не называет её обрезанной.
    assert.deepEqual(
      [JSON.parse(f.state.stdout).meta.truncated, JSON.parse(f.state.stdout).meta.resultId],
      [undefined, stored.resultId],
    );
    f.state.stdout = "";
    const blocked = join(directory, "blocked");
    await writeFile(blocked, "file");
    const exit = await runCli(["status", "--output", join(blocked, "out")], f.io, f.dependencies);
    assert.equal(exit, 1);
    const failed = JSON.parse(f.state.stdout);
    assert.equal(failed.meta.outputFailed, true);
    assert.equal(failed.meta.resultId, stored.resultId);
    assert.equal(calls, 3);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("сбой локального вывода сохраняет применённые записи и частичные сбои без повтора", async () => {
  const outcomes: OperationResult[] = [
    {
      ok: true,
      data: { id: "9007199254740993", mutationOutcome: "confirmed" },
      meta: { operationId: "objects.create", connection: config.name, durationMs: 1 },
    },
    {
      ok: false,
      data: { completed: 1, results: [{ ok: true, data: { mutationOutcome: "confirmed" } }] },
      error: {
        code: "BATCH_FAILED",
        message: "Inspect partial results.",
        mutationOutcome: "indeterminate",
      },
      meta: { operationId: "runtime.batch", connection: config.name, durationMs: 1 },
    },
  ];
  for (const outcome of outcomes) {
    const f = fixture();
    f.runtime.call = async (id, args = {}) => {
      f.state.calls.push({ id, args });
      return outcome;
    };
    f.io.writeFile = async () => {
      throw new Error("synthetic-private-local-path");
    };
    assert.equal(await runCli(["status", "--output", "result.json"], f.io, f.dependencies), 1);
    const received = JSON.parse(f.state.stdout) as OperationResult;
    assert.equal(received.ok, false);
    assert.deepEqual(received.data, outcome.data);
    assert.equal(received.meta.operationId, outcome.meta.operationId);
    assert.equal(received.meta.outputFailed, true);
    if (outcome.error) assert.deepEqual(received.error, outcome.error);
    else {
      assert.equal(received.error?.code, "cli.output_failed");
      assert.equal(received.error?.retryable, false);
      assert.equal(received.error?.details?.operationSucceeded, true);
    }
    assert.equal(f.state.calls.length, 1);
    assert.equal(f.state.closes, 1);
    assert.doesNotMatch(f.state.stdout + f.state.stderr, /synthetic-private-local-path/);
  }
});

test("сбой доставки в stdout сохраняет исходы записи, сохранённые ссылки и успешные экспорты файлов", async () => {
  const privateMarker = "synthetic-private-payload-cookie-request-EPIPE";
  const id = "9007199254740993";
  const resultId = "01234567-89ab-4cde-8f01-23456789abcd";
  const executionId = "hcm_inline_0123456789abcdef0123456789abcdef";
  const TrackingID = "0xFEDCBA9876543210";
  const confirmed: OperationResult = {
    ok: true,
    data: {
      id,
      mutationOutcome: "confirmed",
      document: privateMarker.repeat(1000),
      TrackingID: privateMarker,
    },
    meta: { operationId: "objects.create", connection: config.name, durationMs: 12 },
  };
  const uncertain: OperationResult = {
    ok: false,
    data: { partial: privateMarker },
    error: {
      code: "WRITE_INDETERMINATE",
      message: "Inspect the exact object before repeating the write.",
      retryable: false,
      mutationOutcome: "indeterminate",
      details: { objectId: id, request: privateMarker },
    },
    meta: { operationId: "objects.create", connection: config.name, durationMs: 13 },
  };
  const stored: OperationResult = {
    ok: true,
    data: { resultId, preview: privateMarker },
    meta: {
      operationId: "objects.create",
      connection: config.name,
      durationMs: 14,
      truncated: true,
      resultId,
    },
  };
  const execution: OperationResult = {
    ok: true,
    data: { executionId, result: [privateMarker] },
    meta: { operationId: "execute.script", connection: config.name, durationMs: 15 },
  };
  const task: OperationResult = {
    ok: true,
    data: { TrackingID, unrelated: privateMarker },
    meta: {
      operationId: "web.spxml.callMethodAsync",
      connection: config.name,
      durationMs: 16,
    },
  };
  for (const entry of [
    { result: confirmed, code: "OUTPUT_WRITE_FAILED" },
    { result: uncertain, code: "WRITE_INDETERMINATE" },
    { result: stored, code: "OUTPUT_WRITE_FAILED" },
    { result: execution, code: "OUTPUT_WRITE_FAILED", command: ["exec", "--args", "RESULT=[];"] },
    {
      result: task,
      code: "OUTPUT_WRITE_FAILED",
      command: [
        "api",
        "call",
        "web.spxml.callMethodAsync",
        "--args",
        '{"target":"tools.synthetic_async"}',
      ],
    },
    { result: confirmed, code: "OUTPUT_WRITE_FAILED", output: true },
    { result: confirmed, code: "cli.cleanup_failed", failClose: true },
    { result: confirmed, code: "cli.output_failed", output: true, failExport: true },
  ]) {
    const f = fixture();
    const diagnostics: OperationResult[] = [];
    let stdoutWrites = 0;
    let fileWrites = 0;
    f.runtime.call = async (operationId, args = {}) => {
      f.state.calls.push({ id: operationId, args });
      return entry.result;
    };
    f.io.writeOut = () => {
      stdoutWrites++;
      throw new Error(privateMarker);
    };
    f.io.writeError = (text) => {
      f.state.stderr += text;
      diagnostics.push(JSON.parse(text) as OperationResult);
    };
    f.io.writeFile = async (path, text) => {
      fileWrites++;
      if (entry.failExport) throw new Error(privateMarker);
      f.state.files.set(path, text);
    };
    if (entry.failClose)
      f.runtime.close = async () => {
        f.state.closes++;
        throw new Error(privateMarker);
      };
    const command = entry.command
      ? [...entry.command]
      : ["object", "create", "education_mode", "--args", '{"name":"Synthetic"}'];
    if (entry.output) command.push("--output", "result.json");
    assert.equal(await runCli(command, f.io, f.dependencies), 1);
    const receipt = diagnostics.at(-1)!;
    const returned = receipt.data as Record<string, unknown>;
    assert.equal(receipt.error?.code, entry.code);
    assert.equal(receipt.error?.retryable, false);
    assert.equal(receipt.meta.operationId, entry.result.meta.operationId);
    assert.equal(receipt.meta.connection, entry.result.meta.connection);
    assert.equal(receipt.meta.durationMs, entry.result.meta.durationMs);
    assert.equal(receipt.meta.outputDeliveryFailed, true);
    assert.equal(returned.receiptOnly, true);
    assert.equal(returned.operationSucceeded, entry.result.ok);
    assert.equal(
      returned.mutationOutcome,
      entry.result === confirmed
        ? "confirmed"
        : entry.result === uncertain
          ? "indeterminate"
          : undefined,
    );
    assert.equal(
      returned.id,
      entry.result === confirmed || entry.result === uncertain ? id : undefined,
    );
    if (entry.result === execution) assert.equal(returned.executionId, executionId);
    assert.equal(returned.TrackingID, entry.result === task ? TrackingID : undefined);
    if (entry.result === uncertain) {
      assert.equal(receipt.error?.message, uncertain.error!.message);
      assert.equal(receipt.error?.mutationOutcome, "indeterminate");
      assert.equal(receipt.error?.details, undefined);
    }
    if (entry.result === stored) {
      assert.equal(returned.resultId, resultId);
      assert.equal(receipt.meta.resultId, resultId);
      assert.equal(receipt.meta.truncated, true);
    }
    if (entry.failClose) assert.equal(receipt.meta.cleanupFailed, true);
    if (entry.failExport) assert.equal(receipt.meta.outputFailed, true);
    if (entry.output && !entry.failExport) {
      assert.equal(returned.saved, true);
      assert.equal(returned.output, "result.json");
      assert.deepEqual(JSON.parse(f.state.files.get("result.json")!), entry.result);
    } else assert.equal(returned.saved, undefined);
    assert.equal(stdoutWrites, 1);
    assert.equal(fileWrites, entry.output ? 1 : 0);
    assert.equal(f.state.calls.length, 1);
    assert.equal(f.state.closes, 1);
    assert.equal(f.state.stdout, "");
    assert.equal(Object.hasOwn(entry.result.meta, "outputDeliveryFailed"), false);
    assert.doesNotMatch(f.state.stderr, new RegExp(privateMarker));
    assert.ok(Buffer.byteLength(JSON.stringify(receipt, null, 2), "utf8") <= 4096);
  }
});

test("закрытые stdout и stderr всё равно дают один отказ после завершённой операции", async () => {
  const f = fixture();
  let stdoutWrites = 0;
  let stderrWrites = 0;
  f.io.writeOut = () => {
    stdoutWrites++;
    throw new Error("synthetic-private-stdout");
  };
  f.io.writeError = () => {
    stderrWrites++;
    throw new Error("synthetic-private-stderr");
  };
  assert.equal(await runCli(["status"], f.io, f.dependencies), 1);
  assert.equal(stdoutWrites, 1);
  assert.equal(stderrWrites, 1);
  assert.equal(f.state.calls.length, 1);
  assert.equal(f.state.closes, 1);
  assert.equal(f.state.stdout + f.state.stderr, "");
});

test("жизненный цикл MCP ждёт транспорта перед закрытием runtime и не выдаёт результата CLI", async () => {
  const f = fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.dependencies.runMcp = async () => {
    f.state.mcpRuns++;
    await gate;
  };
  const running = runCli(["mcp"], f.io, f.dependencies);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.state.closes, 0);
  release();
  assert.equal(await running, 0);
  assert.equal(f.state.closes, 1);
  assert.equal(f.state.stdout, "");
});

test("подсказка прав у MCP-сервера говорит, что правку он видит после перезапуска, у команды — нет", async () => {
  const f = fixture();
  const served: ConnectionConfig[] = [];
  f.dependencies.loadConfiguration = () => ({ ...config });
  f.dependencies.createRuntime = (loaded) => {
    served.push(loaded);
    return f.runtime;
  };
  assert.equal(await runCli(["mcp"], f.io, f.dependencies), 0);
  assert.equal(await runCli(["status"], f.io, f.dependencies), 0);
  assert.match(permissionHint(served[0]!, "write"), /MCP-сервер видит правку после перезапуска\.$/);
  assert.doesNotMatch(permissionHint(served[1]!, "write"), /MCP-сервер/);
});

test("ввод CLI не ограничен размером: код больше 8 МиБ доходит до операции целиком", async () => {
  const code = "x".repeat(8 * 1024 * 1024 + 1);
  assert.deepEqual(await commandInvocation(parseArguments(["exec", "--stdin"]), fixture(code).io), {
    operationId: "execute.script",
    args: { code },
  });
});

test("пароль через stdin — отдельный ввод учётных данных, сохраняет пробелы и никогда не становится данными результата", async () => {
  const f = fixture(" synthetic-private-password \r\n");
  let supplied: string | undefined;
  f.dependencies.loadConfiguration = (options) => {
    supplied = options.password;
    f.state.loads++;
    return config;
  };
  assert.equal(await runCli(["status", "--password-stdin"], f.io, f.dependencies), 0);
  assert.equal(supplied, " synthetic-private-password ");
  assert.doesNotMatch(f.state.stdout + f.state.stderr, /synthetic-private-password/);
  for (const text of ["", "one\ntwo", "x\0y", "x".repeat(65537)]) {
    const invalid = fixture(text);
    assert.equal(await runCli(["status", "--password-stdin"], invalid.io, invalid.dependencies), 2);
    assert.equal(invalid.state.loads, 0);
    assert.equal(invalid.state.calls.length, 0);
  }
});

test("загрузка файла передаёт двоичный ввод любого размера точно, без преобразования из UTF-8", async () => {
  const bytes = Buffer.from([0, 255, 254, 65]);
  for (const [action, target] of [["upload", "synthetic.bin"]]) {
    const f = fixture();
    f.io.readBinaryFile = async () => bytes;
    assert.equal(
      await runCli(
        ["file", action!, target!, "--input-file", "synthetic.bin"],
        f.io,
        f.dependencies,
      ),
      0,
    );
    assert.deepEqual(f.state.calls[0]?.args, {
      data: { base64: bytes.toString("base64") },
      filename: target,
    });
    const stdin = fixture();
    stdin.io.readBinaryStdin = async () => bytes;
    assert.equal(
      await runCli(["file", action!, target!, "--stdin"], stdin.io, stdin.dependencies),
      0,
    );
    assert.deepEqual(stdin.state.calls, f.state.calls);
    const large = fixture();
    large.io.readBinaryFile = async () => Buffer.alloc(8 * 1024 * 1024 + 1, 7);
    assert.equal(
      await runCli(
        ["file", action!, target!, "--input-file", "synthetic.bin"],
        large.io,
        large.dependencies,
      ),
      0,
    );
    const sent = large.state.calls[0]?.args.data as { base64: string };
    assert.deepEqual(Buffer.from(sent.base64, "base64"), Buffer.alloc(8 * 1024 * 1024 + 1, 7));
    const unsupported = fixture("Synthetic");
    delete unsupported.io.readBinaryFile;
    assert.equal(
      await runCli(
        ["file", action!, target!, "--input-file", "synthetic.bin"],
        unsupported.io,
        unsupported.dependencies,
      ),
      2,
    );
    assert.equal(unsupported.state.loads, 0);
  }
});

test("files upload — основная команда загрузки, а file upload — прежнее имя на том же обработчике", async () => {
  assert.equal(NAMES["web.pages.uploadFile"]?.[1], "wtctl files upload");
  const top = cliHelp().commands as Record<string, string>;
  assert.equal(Object.hasOwn(top, "file"), false);
  assert.match(top.files ?? "", /upload/);
  const filesHelp = cliHelp("files") as { usage: string[] };
  assert.ok(
    filesHelp.usage.some(
      (line) => line.includes("wtctl files upload") && line.includes("report.txt"),
    ),
  );
  assert.equal(
    filesHelp.usage.some((line) => line.includes(".bin")),
    false,
  );
  const aliasHelp = cliHelp("file") as { usage: string[]; notes?: string[] };
  assert.ok(aliasHelp.usage.some((line) => line.includes("wtctl files upload")));
  assert.ok(aliasHelp.notes?.some((line) => line.includes("file upload")));

  const primary = fixture();
  const alias = fixture();
  const payload = Buffer.from("hello-upload", "utf8");
  primary.io.readBinaryFile = async () => payload;
  alias.io.readBinaryFile = async () => payload;
  assert.equal(
    await runCli(
      [
        "files",
        "upload",
        "report.txt",
        "--input-file",
        "report.txt",
        "--content-type",
        "text/plain",
      ],
      primary.io,
      primary.dependencies,
    ),
    0,
  );
  assert.equal(
    await runCli(
      [
        "file",
        "upload",
        "report.txt",
        "--input-file",
        "report.txt",
        "--content-type",
        "text/plain",
      ],
      alias.io,
      alias.dependencies,
    ),
    0,
  );
  assert.deepEqual(primary.state.calls, alias.state.calls);
  assert.equal(await runCli(["file", "get"], primary.io, primary.dependencies), 2);
});

test("config list выводит разрешённые поля без паролей, работает при незаданном passwordEnv и на старом формате", async () => {
  const secret = "synthetic-never-print-password";
  const fileText = JSON.stringify({
    defaultConnection: "prod",
    extraTopLevel: "ignored-in-list",
    connections: {
      dev: {
        baseUrl: "http://dev.test",
        username: "dev-user",
        password: secret,
        permissions: { write: true, execute: false },
        timeoutMs: 0,
        runtimeDir: "/private/runtime/path",
        customPrivateNote: "must-not-appear",
      },
      prod: {
        baseUrl: "https://prod.test/hcm",
        usernameEnv: "WTCTL_TEST_UNSET_USER_999",
        passwordEnv: "WTCTL_TEST_UNSET_PASS_999",
        permissions: { write: false, execute: true },
        outputLimitBytes: 8192,
      },
    },
  });
  const f = fixture(fileText);
  assert.equal(await runCli(["config", "list", "--config", "c.json"], f.io, f.dependencies), 0);
  assert.equal(f.state.loads, 0);
  assert.doesNotMatch(f.state.stdout + f.state.stderr, new RegExp(secret));
  assert.doesNotMatch(
    f.state.stdout,
    /customPrivateNote|extraTopLevel|dev-user|runtimeDir|timeoutMs|outputLimitBytes/,
  );
  const listed = JSON.parse(f.state.stdout) as OperationResult;
  assert.equal(listed.meta.operationId, "cli.config.list");
  assert.deepEqual(listed.data, {
    path: "c.json",
    defaultConnection: "prod",
    connections: [
      {
        name: "dev",
        default: false,
        baseUrl: "http://dev.test/",
        permissions: { write: true, execute: false },
        credentials: { username: "file", password: "file" },
      },
      {
        name: "prod",
        default: true,
        baseUrl: "https://prod.test/hcm",
        permissions: { write: false, execute: true },
        credentials: {
          username: "env",
          usernameEnv: "WTCTL_TEST_UNSET_USER_999",
          password: "env",
          passwordEnv: "WTCTL_TEST_UNSET_PASS_999",
        },
      },
    ],
  });

  // defaultConnection указывает на отсутствующее подключение: не выдаётся за существующее.
  const dangling = fixture(
    JSON.stringify({
      defaultConnection: "missing",
      connections: { dev: { baseUrl: "http://dev.test" } },
    }),
  );
  assert.equal(
    await runCli(["config", "list", "--config", "d.json"], dangling.io, dangling.dependencies),
    0,
  );
  assert.deepEqual(JSON.parse(dangling.state.stdout).data, {
    path: "d.json",
    connections: [
      {
        name: "dev",
        default: false,
        baseUrl: "http://dev.test/",
        permissions: { write: false, execute: false },
        credentials: { username: "none", password: "none" },
      },
    ],
  });

  // Старый формат файла без раздела connections (включая явный defaultConnection).
  const legacy = fixture(
    JSON.stringify({
      defaultConnection: "named",
      baseUrl: "http://legacy.test",
      username: "u",
      password: secret,
    }),
  );
  assert.equal(
    await runCli(["config", "list", "--config", "old.json"], legacy.io, legacy.dependencies),
    0,
  );
  assert.doesNotMatch(legacy.state.stdout, new RegExp(secret));
  assert.deepEqual(JSON.parse(legacy.state.stdout).data, {
    path: "old.json",
    defaultConnection: "named",
    legacy: true,
    connections: [
      {
        name: "named",
        default: true,
        baseUrl: "http://legacy.test/",
        permissions: { write: false, execute: false },
        credentials: { username: "file", password: "file" },
      },
    ],
  });

  // Неверный URL (включая хвостовые ?/#) отклоняется; --output на сам файл подключений и --password-stdin отклоняются.
  for (const url of ["ftp://bad.test", "http://a.test/app?", "http://a.test/app#"]) {
    const badUrl = fixture(JSON.stringify({ connections: { bad: { baseUrl: url } } }));
    assert.equal(
      await runCli(["config", "list", "--config", "bad.json"], badUrl.io, badUrl.dependencies),
      1,
      url,
    );
    assert.equal(JSON.parse(badUrl.state.stderr).error.code, "INVALID_CONFIG", url);
  }
  const sameOut = fixture(fileText);
  assert.equal(
    await runCli(
      ["config", "list", "--config", "c.json", "--output", "c.json"],
      sameOut.io,
      sameOut.dependencies,
    ),
    2,
  );
  assert.equal(sameOut.state.files.size, 0);
  assert.equal(
    await runCli(
      ["config", "list", "--config", "c.json", "--password-stdin"],
      f.io,
      f.dependencies,
    ),
    2,
  );
});

test("config set меняет поля через правила config.ts, сохраняет неизвестное и защищён от гонки", async () => {
  const initial = JSON.stringify({
    defaultConnection: "dev",
    comment: "keep-top",
    connections: {
      dev: {
        baseUrl: "http://dev.test/",
        username: "dev-user",
        passwordEnv: "WTCTL_DEV_PASS",
        permissions: { write: false, execute: false, customFlag: "keep-perm" },
        extraField: "keep-profile",
      },
      prod: {
        baseUrl: "https://prod.test/",
        username: "prod-user",
        password: "synthetic-prod-secret",
        permissions: { write: false, execute: false },
      },
    },
  });

  // Успешная правка по имени аргументом + все числовые поля и --default.
  const f = fixture(initial);
  const code = await runCli(
    [
      "config",
      "set",
      "prod",
      "--config",
      "c.json",
      "--write",
      "true",
      "--execute",
      "false",
      "--default",
      "--url",
      "https://prod2.test",
      "--timeout-ms",
      "12000",
      "--max-response-bytes",
      "4096",
      "--output-limit-bytes",
      "2048",
      "--runtime-dir",
      "./rt",
      "--results-max-bytes",
      "0",
      "--results-max-age-days",
      "14",
      "--journal-max-bytes",
      "8192",
    ],
    f.io,
    f.dependencies,
  );
  assert.equal(code, 0, f.state.stderr);
  assert.doesNotMatch(f.state.stdout + f.state.stderr, /synthetic-prod-secret/);
  const saved = JSON.parse(f.state.files.get("c.json")!);
  assert.equal(saved.defaultConnection, "prod");
  assert.equal(saved.comment, "keep-top");
  assert.equal(saved.connections.dev.extraField, "keep-profile");
  assert.equal(saved.connections.dev.passwordEnv, "WTCTL_DEV_PASS");
  assert.equal(saved.connections.dev.permissions.customFlag, "keep-perm");
  assert.deepEqual(saved.connections.prod, {
    baseUrl: "https://prod2.test/",
    username: "prod-user",
    password: "synthetic-prod-secret",
    permissions: { write: true, execute: false },
    timeoutMs: 12000,
    maxResponseBytes: 4096,
    outputLimitBytes: 2048,
    runtimeDir: "./rt",
    resultsMaxBytes: 0,
    resultsMaxAgeDays: 14,
    journalMaxBytes: 8192,
  });

  // Правка подключения по умолчанию (без имени) сохраняет неизвестные поля и passwordEnv.
  const def = fixture(initial);
  assert.equal(
    await runCli(
      ["config", "set", "--config", "c.json", "--write", "true"],
      def.io,
      def.dependencies,
    ),
    0,
  );
  const defSaved = JSON.parse(def.state.files.get("c.json")!);
  assert.equal(defSaved.connections.dev.passwordEnv, "WTCTL_DEV_PASS");
  assert.equal(defSaved.connections.dev.extraField, "keep-profile");
  assert.deepEqual(defSaved.connections.dev.permissions, {
    write: true,
    execute: false,
    customFlag: "keep-perm",
  });

  // Правка без имени следует WTCTL_CONNECTION, если он задан.
  const prevEnv = process.env.WTCTL_CONNECTION;
  try {
    process.env.WTCTL_CONNECTION = "prod";
    const byEnv = fixture(initial);
    assert.equal(
      await runCli(
        ["config", "set", "--config", "c.json", "--write", "true"],
        byEnv.io,
        byEnv.dependencies,
      ),
      0,
    );
    const envSaved = JSON.parse(byEnv.state.files.get("c.json")!);
    assert.equal(envSaved.connections.prod.permissions.write, true);
    assert.equal(envSaved.connections.dev.permissions.write, false);
  } finally {
    if (prevEnv === undefined) delete process.env.WTCTL_CONNECTION;
    else process.env.WTCTL_CONNECTION = prevEnv;
  }

  // Конфликт одновременной записи: файл поменялся между чтением и записью у set и у init.
  const race = fixture(initial);
  let reads = 0;
  race.io.readFile = async () => (++reads === 1 ? initial : '{"changed":true}');
  assert.equal(
    await runCli(
      ["config", "set", "dev", "--config", "c.json", "--write", "true"],
      race.io,
      race.dependencies,
    ),
    1,
  );
  assert.equal(JSON.parse(race.state.stderr).error.code, "CONFIG_CONFLICT");
  assert.equal(race.state.files.size, 0);

  const initRace = fixture(initial);
  let initReads = 0;
  initRace.io.readFile = async () => (++initReads === 1 ? initial : '{"changed":true}');
  assert.equal(
    await runCli(
      [
        "config",
        "init",
        "--config",
        "c.json",
        "--name",
        "stage",
        "--url",
        "http://stage.test",
        "--username",
        "u",
        "--password-env",
        "WTCTL_STAGE_PASS",
      ],
      initRace.io,
      initRace.dependencies,
    ),
    1,
  );
  assert.equal(JSON.parse(initRace.state.stderr).error.code, "CONFIG_CONFLICT");
  assert.equal(initRace.state.files.size, 0);

  // Предел размера 1 МиБ проверяется до записи.
  const nearLimit = JSON.stringify({
    connections: { dev: { baseUrl: "http://dev.test/" } },
    pad: "a".repeat(1024 * 1024 - 90),
  });
  const tooBig = fixture(nearLimit);
  assert.equal(
    await runCli(
      ["config", "set", "dev", "--config", "c.json", "--timeout-ms", "12345"],
      tooBig.io,
      tooBig.dependencies,
    ),
    1,
  );
  assert.equal(JSON.parse(tooBig.state.stderr).error.code, "INVALID_CONFIG");
  assert.equal(tooBig.state.files.size, 0);

  // Отказы: старый формат, выход за границы config.ts, URL с ?/#, --output, --password-stdin, оба способа имени, без изменений.
  const legacy = fixture(JSON.stringify({ baseUrl: "http://legacy.test/" }));
  assert.equal(
    await runCli(
      ["config", "set", "--config", "old.json", "--write", "true"],
      legacy.io,
      legacy.dependencies,
    ),
    1,
  );
  assert.equal(JSON.parse(legacy.state.stderr).error.code, "INVALID_CONFIG");

  for (const badArgs of [
    ["config", "set", "dev", "--config", "c.json", "--timeout-ms", "0"],
    ["config", "set", "dev", "--config", "c.json", "--url", "http://a.test/app?"],
    ["config", "set", "dev", "--config", "c.json", "--url", "http://a.test/app#"],
  ]) {
    const bad = fixture(initial);
    assert.equal(await runCli(badArgs, bad.io, bad.dependencies), 1, badArgs.join(" "));
    assert.equal(JSON.parse(bad.state.stderr).error.code, "INVALID_CONFIG", badArgs.join(" "));
    assert.equal(bad.state.files.size, 0);
  }

  for (const invalid of [
    ["config", "set", "dev", "--write", "true", "--output", "out.json"],
    ["config", "set", "dev", "--write", "true", "--password-stdin"],
    ["config", "set", "dev", "--connection", "prod", "--write", "true"],
    ["config", "set", "dev", "--write", "yes"],
    ["config", "set", "dev"],
  ]) {
    const bad = fixture(initial);
    assert.equal(await runCli(invalid, bad.io, bad.dependencies), 2, invalid.join(" "));
    assert.equal(bad.state.files.size, 0);
  }

  // Висячий defaultConnection в файле не возвращается в ответе config set, как и в config list.
  const dangling = JSON.stringify({
    defaultConnection: "missing",
    connections: { dev: { baseUrl: "http://dev.test/" } },
  });
  const setDangling = fixture(dangling);
  assert.equal(
    await runCli(
      ["config", "set", "dev", "--config", "c.json", "--write", "true"],
      setDangling.io,
      setDangling.dependencies,
    ),
    0,
  );
  const danglingOut = JSON.parse(setDangling.state.stdout).data;
  assert.equal(danglingOut.defaultConnection, undefined);
  assert.equal(danglingOut.connection.default, false);
});

test("подсказка прав для файла с connections называет wtctl config set", async () => {
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { loadConfig } = await import("../src/config.js");
  const dir = await mkdtemp(join(tmpdir(), "wtctl-hint-"));
  try {
    const file = join(dir, "connections.json");
    await writeFile(
      file,
      JSON.stringify({
        defaultConnection: "dev",
        connections: {
          dev: { baseUrl: "http://dev.test/" },
          "-h": { baseUrl: "http://flag.test/" },
          "--dev": { baseUrl: "http://double-dash.test/" },
        },
      }),
    );
    const loaded = loadConfig({ configPath: file });
    const hint = permissionHint(loaded, "write");
    assert.match(hint, /wtctl --config ФАЙЛ config set dev --write true/);
    assert.match(hint, /permissions\.write: true/);

    for (const name of ["-h", "--dev"]) {
      const flagged = loadConfig({ configPath: file, connection: name });
      const flaggedHint = permissionHint(flagged, "execute");
      assert.ok(
        flaggedHint.includes(`wtctl --config ФАЙЛ config set --connection=${name} --execute true`),
        flaggedHint,
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("config init отклоняет --output на ту же цель через симлинк папки, когда подпапки ещё нет", async (t) => {
  const { mkdir, mkdtemp, rm, symlink } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "wtctl-init-link-"));
  try {
    const real = join(dir, "real");
    const alias = join(dir, "alias");
    await mkdir(real, { recursive: true });
    try {
      await symlink(real, alias, "dir");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EPERM") {
        t.skip("ОС не разрешает создание симлинков без прав");
        return;
      }
      throw error;
    }
    const f = fixture();
    const code = await runCli(
      [
        "config",
        "init",
        "--config",
        join(alias, "new", "connections.json"),
        "--output",
        join(real, "new", "connections.json"),
        "--url",
        "http://dev.test/",
        "--username",
        "u",
        "--password-env",
        "WTCTL_PASS",
      ],
      f.io,
      f.dependencies,
    );
    assert.equal(code, 2);
    assert.equal(f.state.files.size, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("короткие глобальные и контекстные флаги работают в формах -x val и -x=val, а повторы отклоняются", async () => {
  // Глобальные короткие флаги и значения с дефисом через =.
  assert.deepEqual(parseArguments(["-c", "dev", "-o=out.json", "-q", "-y", "status"]).options, {
    connection: "dev",
    output: "out.json",
    quiet: true,
    yes: true,
  });
  for (const argv of [
    ["-c=dev", "status"],
    ["--connection=dev", "status"],
  ]) {
    assert.equal(parseArguments(argv).options.connection, "dev");
  }
  for (const value of ["-h", "--dev"]) {
    assert.equal(parseArguments([`--connection=${value}`, "status"]).options.connection, value);
    assert.equal(parseArguments([`-c=${value}`, "status"]).options.connection, value);
  }
  assert.deepEqual(parseArguments(["-h"]).positionals, ["help"]);
  assert.deepEqual(parseArguments(["-v"]).positionals, ["version"]);

  // Контекстные короткие флаги для команд и подкоманд.
  const shortCases: readonly [string[], string, Record<string, unknown>, string?][] = [
    [["types", "-s", "collab", "-n", "5"], "schema.types", { search: "collab", limit: 5 }],
    [
      ["schema", "collaborator", "-s=name", "-n=10"],
      "schema.get",
      { type: "collaborator", search: "name", limit: 10 },
    ],
    [
      ["query", "--catalog", "collaborators", "-w", '{"code":"a"}', "-f", "id,fullname", "-n", "7"],
      "runtime.query",
      { catalog: "collaborators", where: { code: "a" }, fields: ["id", "fullname"], limit: 7 },
    ],
    [
      ["query", "--catalog", "collaborators", "-i", "where.json"],
      "runtime.query",
      { catalog: "collaborators", where: { code: "a" } },
      '{"code":"a"}',
    ],
    [
      ["object", "get", "0x1", "-f", "id,name"],
      "objects.get",
      { id: "0x1", fields: ["id", "name"] },
    ],
    [
      ["object", "patch", "0x1", "-i", "patch.json"],
      "objects.patch",
      { id: "0x1", patch: { name: "New" } },
      '{"name":"New"}',
    ],
    [
      ["exec", "RESULT=[];", "-p", '{"id":"0x1"}'],
      "execute.script",
      { code: "RESULT=[];", params: { id: "0x1" } },
    ],
    [["rpc", "list", "-n", "12"], "rpc.list", { limit: 12 }],
    [["logs", "list", "-n", "8"], "logs.list", { limit: 8 }],
    [["logs", "search", "x.log", "-n", "4"], "logs.search", { file: "x.log", limit: 4 }],
    [["result", "read", "r1", "-n", "25"], "results.read", { resultId: "r1", limit: 25 }],
    [
      ["files", "list", "x-local://wtv", "-s", "form"],
      "files.list",
      { url: "x-local://wtv", search: "form" },
    ],
    [
      ["files", "upload", "report.txt", "-i", "report.txt"],
      "web.pages.uploadFile",
      { filename: "report.txt", data: { base64: "QQ==" } },
      "A",
    ],
    [
      ["file", "upload", "report.txt", "-i", "report.txt"],
      "web.pages.uploadFile",
      { filename: "report.txt", data: { base64: "QQ==" } },
      "A",
    ],
    [
      ["doc", "put", "x-local://wt_data/1.xml", "-i", "doc.xml"],
      "native.lds.putDoc",
      { url: "x-local://wt_data/1.xml", data: "<a/>" },
      "<a/>",
    ],
    [
      ["run", "-i", "batch.json"],
      "runtime.batch",
      { steps: [{ id: "runtime.status" }] },
      '{"steps":[{"id":"runtime.status"}]}',
    ],
  ];
  for (const [argv, operationId, expectedArgs, input] of shortCases) {
    const f = fixture(input);
    const invoked = await commandInvocation(parseArguments(argv), f.io);
    assert.deepEqual(invoked, { operationId, args: expectedArgs }, argv.join(" "));
  }
  const apiShort = JSON.parse(
    (await offline(["api", "list", "--effect", "read", "-n", "2"])).stdout,
  ) as OperationResult;
  assert.equal((apiShort.data as { operations: unknown[] }).operations.length, 2);

  // Повтор неповторяемого флага через короткую и длинную формы.
  for (const [argv, expected] of [
    [["-c", "a", "--connection", "b", "status"], "Флаг --connection повторяется."],
    [["--connection", "a", "-c=b", "status"], "Флаг --connection повторяется."],
    [["types", "-n", "1", "--limit", "2"], "Флаг --limit повторяется."],
    [["status", "-q", "--quiet"], "Флаг --quiet повторяется."],
    [["-v", "--version"], "Флаг --version повторяется."],
    [["status", "-q=true"], "Флаг --quiet пишется без значения."],
  ] as const) {
    assert.throws(
      () => parseArguments([...argv]),
      (error: unknown) => error instanceof CliInputError && error.message === expected,
      argv.join(" "),
    );
  }
});

test("повторяемый флаг накапливает значения в repeatedOption, а обычный флаг по-прежнему отклоняет повтор", () => {
  const customRegistry: ParseRegistry = {
    globalOptions: GLOBAL_OPTIONS,
    commands: [
      {
        name: "demo",
        group: "data",
        summary: "Проверка повторяемого флага.",
        usage: ["wtctl demo"],
        options: [
          {
            name: "where",
            short: "w",
            type: "string",
            repeatable: true,
            valueLabel: "УСЛОВИЕ",
            description: "Условие отбора.",
          },
          {
            name: "limit",
            short: "n",
            type: "string",
            valueLabel: "N",
            description: "Предел строк.",
          },
        ],
      },
    ],
  };

  const multi = parseArguments(
    ["demo", "-w", "a=1", "--where", "b=2", "-w=c=3", "--where=d=4", "-n", "10"],
    customRegistry,
  );
  assert.deepEqual(repeatedOption(multi, "where"), ["a=1", "b=2", "c=3", "d=4"]);
  assert.deepEqual(repeatedOption(multi, "limit"), ["10"]);
  assert.deepEqual(repeatedOption(multi, "missing"), []);

  const single = parseArguments(["demo", "-w", "only=1"], customRegistry);
  assert.deepEqual(repeatedOption(single, "where"), ["only=1"]);

  assert.throws(
    () => parseArguments(["demo", "-n", "1", "--limit", "2"], customRegistry),
    (error: unknown) =>
      error instanceof CliInputError && error.message === "Флаг --limit повторяется.",
  );
});

test("неизвестные короткие флаги не раскрывают значения, а help с ошибочной подкомандой сообщает допустимые", async () => {
  for (const [argv, expectedMessage] of [
    [["status", "-z=synthetic-secret"], "Неизвестный флаг -z."],
    [["status", "-z", "synthetic-secret"], "Неизвестный флаг -z."],
    [["status", "-f=synthetic-secret"], "Неизвестный флаг -f."],
    [["status", "-!=synthetic-secret"], "Неизвестный флаг."],
    [["status", "-1=synthetic-secret"], "Неизвестный флаг."],
    [["status", "-password=synthetic-secret"], "Неизвестный флаг -password."],
  ] as const) {
    const error = await refuse([...argv]);
    assert.equal(error.message, expectedMessage, argv.join(" "));
    assert.match(error.hint ?? "", /Справка: wtctl help status\.$/, argv.join(" "));
  }
  const secretShort = await refuse(["-c", "dev", "status", "-password=synthetic-secret"]);
  assert.match(secretShort.hint ?? "", /Пароль в командной строке не принимается/);
  assert.match(secretShort.hint ?? "", /Справка: wtctl help status\.$/);

  const singleDashLong = await refuse(["status", "-json"]);
  assert.equal(singleDashLong.message, "Неизвестный флаг -json.");
  assert.equal(singleDashLong.hint, "Похожий: --json. Справка: wtctl help status.");

  assert.equal(
    (await refuse(["help", "object", "unknown"])).message,
    "Команды wtctl object unknown нет: есть get, create, patch, edit, delete.",
  );
  assert.equal(
    (await refuse(["help", "object", "synthetic-secret-1"])).message,
    "Неизвестная команда после wtctl object: есть get, create, patch, edit, delete.",
  );
  assert.equal(
    (await refuse(["help", "rpc", "foo"])).message,
    "Команды wtctl rpc foo нет: есть list, describe или вызов БИБЛИОТЕКА ФУНКЦИЯ.",
  );
  assert.equal(
    (await refuse(["help", "file", "get"])).message,
    "Команды wtctl file get нет: есть upload.",
  );
  assert.equal((await refuse(["help", "query", "extra"])).message, "Лишние аргументы команды.");
  assert.equal((await refuse(["help", "help", "extra"])).message, "Лишние аргументы команды.");
  assert.equal(
    (await refuse(["help", "object", "patch", "extra"])).message,
    "Лишние аргументы команды.",
  );
  assert.ok((await offline(["help", "file", "upload"])).stdout.startsWith("wtctl file upload — "));
});

test("реестр команд не содержит конфликтов коротких и длинных флагов внутри областей видимости", () => {
  const globalLong = new Set(GLOBAL_OPTIONS.map((o) => o.name));
  const globalShort = new Set(GLOBAL_OPTIONS.map((o) => o.short).filter(Boolean));
  assert.equal(globalLong.size, GLOBAL_OPTIONS.length);
  assert.equal(globalShort.size, GLOBAL_OPTIONS.filter((o) => o.short).length);

  for (const command of CLI_COMMANDS) {
    const scopes = [
      { label: command.name, options: command.options ?? [] },
      ...(command.subcommands ?? []).map((sub) => ({
        label: `${command.name} ${sub.name}`,
        options: sub.options ?? [],
      })),
    ];
    for (const { label, options } of scopes) {
      const seenLong = new Set(globalLong);
      const localLong = new Set<string>();
      const seenShort = new Set(globalShort);
      for (const option of options) {
        if (option.overridesGlobal) {
          assert.equal(
            globalLong.has(option.name),
            true,
            `${label}: overridesGlobal без глобального --${option.name}`,
          );
          assert.equal(localLong.has(option.name), false, `${label}: дубль --${option.name}`);
        } else {
          assert.equal(seenLong.has(option.name), false, `${label}: дубль --${option.name}`);
        }
        localLong.add(option.name);
        seenLong.add(option.name);
        if (option.short) {
          assert.equal(seenShort.has(option.short), false, `${label}: дубль -${option.short}`);
          seenShort.add(option.short);
        }
      }
    }
  }
});

test("краевые случаи коротких флагов: поглощение -h, слитые значения, имена с дефисом, приоритет и смешанные типы", async () => {
  // Короткий строковый флаг не поглощает отдельный -h, а -o=-h и отрицательные числа работают.
  const missingVal = await refuse(["-o", "-h", "status"]);
  assert.equal(missingVal.message, "Для --output требуется значение.");
  assert.equal(parseArguments(["-o=-h", "status"]).options.output, "-h");
  assert.equal(parseArguments(["types", "-n", "-1"]).options.limit, "-1");

  // Слитое значение -cExampleValue не раскрывается в сообщении об ошибке.
  const glued = await refuse(["status", "-cExampleValue"]);
  assert.doesNotMatch(glued.message, /ExampleValue/);
  assert.doesNotMatch(glued.hint ?? "", /ExampleValue/);

  // Позиционный аргумент с дефисом (имя файла) работает без --.
  const upload = fixture("A");
  const uploadCode = await runCli(
    ["files", "upload", "-report.txt", "--input-file", "report.txt"],
    upload.io,
    upload.dependencies,
  );
  assert.equal(uploadCode, 0, upload.state.stderr);
  assert.equal(upload.state.calls[0]?.args.filename, "-report.txt");

  // Конфликт источников ввода и --password-stdin + --stdin отклоняются и вместе с --help.
  const conflictHelp = await refuse([
    "query",
    "--input-file",
    "demo.json",
    "--args",
    "{}",
    "--help",
  ]);
  assert.equal(
    conflictHelp.message,
    "Нужно выбрать один источник: --input-file, --stdin или --args.",
  );
  const stdinHelp = await refuse(["--password-stdin", "--stdin", "--help"]);
  assert.equal(stdinHelp.message, "--password-stdin и --stdin вместе не работают: stdin один.");
  assert.match(stdinHelp.hint ?? "", /--input-file/);

  // commandOf и подсказка об ошибке видят ту же команду, что и парсер, включая локальные короткие флаги до команды.
  const beforeCmd = await refuse(["-s", "schema", "types", "--bogus"]);
  assert.equal(beforeCmd.hint, "Справка: wtctl help types.");

  // При неизвестной подкоманде короткий и длинный флаги ведут к одной ошибке о подкоманде; --help даёт обзор.
  const unknownSubShort = await refuse(["object", "unknown", "-n", "1"]);
  const unknownSubLong = await refuse(["object", "unknown", "--limit", "1"]);
  assert.equal(unknownSubShort.message, unknownSubLong.message);
  assert.equal(
    (await offline(["object", "unknown", "--help"])).stdout,
    (await offline(["help", "object"])).stdout,
  );

  // Смешанный короткий флаг (-f как string у одной команды и boolean у другой) до команды.
  const mixedRegistry: ParseRegistry = {
    globalOptions: GLOBAL_OPTIONS,
    commands: [
      {
        name: "object",
        group: "data",
        summary: "Объект.",
        subcommands: [
          {
            name: "get",
            summary: "Прочитать.",
            usage: ["wtctl object get ID"],
            options: [{ name: "fields", short: "f", type: "string", description: "Поля." }],
          },
        ],
      },
      {
        name: "logs",
        group: "files",
        summary: "Логи.",
        subcommands: [
          {
            name: "tail",
            summary: "Хвост.",
            usage: ["wtctl logs tail FILE"],
            options: [{ name: "follow", short: "f", type: "boolean", description: "Следить." }],
          },
        ],
      },
    ],
  };
  const strBefore = parseArguments(["-f", "id", "object", "get", "0x1"], mixedRegistry);
  assert.deepEqual(strBefore.positionals, ["object", "get", "0x1"]);
  assert.equal(strBefore.options.fields, "id");
  const boolBefore = parseArguments(["-f", "logs", "tail", "xhttp"], mixedRegistry);
  assert.deepEqual(boolBefore.positionals, ["logs", "tail", "xhttp"]);
  assert.equal(boolBefore.options.follow, true);
});

test("wtctl sdk path, version --json, глобальные --output-limit-bytes/--timeout-ms и подсказки справки", async () => {
  const sdkPath = resolve("dist", "index.js");
  const sdkUrl = pathToFileURL(sdkPath).href;
  const local = { node: process.execPath, script: resolve("dist", "cli", "bin.js"), sdk: sdkUrl };
  const runLocal = async (argv: string[], stdoutIsTTY = false) => {
    const f = fixture();
    const code = await runCli(
      argv,
      { ...f.io, stdoutIsTTY, color: false },
      { ...f.dependencies, local },
    );
    assert.equal(f.state.loads + f.state.calls.length, 0, argv.join(" "));
    return { code, stdout: f.state.stdout, stderr: f.state.stderr };
  };

  assert.equal((await runLocal(["sdk", "path", "--format", "raw"])).stdout, `${sdkPath}\n`);
  const sdkData = JSON.parse((await runLocal(["sdk", "path", "--json"])).stdout).data;
  assert.equal(sdkData.path, sdkPath);
  assert.equal(sdkData.url, sdkUrl);
  assert.match((await runLocal(["sdk", "path"], true)).stdout, /Путь:/);
  assert.deepEqual(JSON.parse((await runLocal(["version", "--json"])).stdout).data.sdk, {
    path: sdkPath,
    url: sdkUrl,
  });
  for (const bad of [
    ["sdk"],
    ["sdk", "x"],
    ["sdk", "path", "--format", "csv"],
    ["sdk", "path", "--password-stdin"],
  ])
    assert.equal((await runLocal(bad)).code, 2, bad.join(" "));
  const noSdk = fixture();
  assert.equal(await runCli(["sdk", "path", "--json"], noSdk.io, noSdk.dependencies), 1);
  assert.equal(JSON.parse(noSdk.state.stderr).error.code, "SDK_NOT_FOUND");

  // Глобальные --output-limit-bytes и --timeout-ms перекрывают конфиг и env; границы проверяются с кодом 2.
  const dir = await mkdtemp(join(tmpdir(), "wtctl-cli-limits-"));
  const prevLimit = process.env.WTCTL_OUTPUT_LIMIT_BYTES;
  const prevTimeout = process.env.WTCTL_TIMEOUT_MS;
  try {
    const cfgPath = join(dir, "connections.json");
    await writeFile(
      cfgPath,
      JSON.stringify({
        defaultConnection: "dev",
        connections: {
          dev: { baseUrl: "http://example.invalid/", outputLimitBytes: 4096, timeoutMs: 5000 },
        },
      }),
    );
    process.env.WTCTL_OUTPUT_LIMIT_BYTES = "8192";
    process.env.WTCTL_TIMEOUT_MS = "10000";
    let loadedCfg: ConnectionConfig | undefined;
    const f = fixture();
    assert.equal(
      await runCli(
        [
          "--config",
          cfgPath,
          "--output-limit-bytes",
          "33554432",
          "--timeout-ms",
          "600000",
          "status",
        ],
        f.io,
        {
          ...f.dependencies,
          loadConfiguration: ({ defaultOutputLimitBytes, outputLimitBytes, timeoutMs, ...opts }) =>
            loadConfigWithDefaults(
              {
                ...opts,
                settings: {
                  ...(outputLimitBytes ? { outputLimitBytes } : {}),
                  ...(timeoutMs ? { timeoutMs } : {}),
                },
              },
              defaultOutputLimitBytes ? { outputLimitBytes: defaultOutputLimitBytes } : undefined,
            ),
          createRuntime: (loaded) => {
            loadedCfg = loaded;
            return f.runtime;
          },
        },
      ),
      0,
    );
    assert.equal(loadedCfg?.outputLimitBytes, 32 * 1024 * 1024);
    assert.equal(loadedCfg?.timeoutMs, 600_000);

    for (const bad of [
      ["--output-limit-bytes", "1023", "status"],
      ["--output-limit-bytes", "33554433", "status"],
      ["--timeout-ms", "0", "status"],
      ["--timeout-ms", "600001", "status"],
    ]) {
      const bf = fixture();
      assert.equal(await runCli(bad, bf.io, bf.dependencies), 2);
      assert.equal(bf.state.loads, 0);
    }

    // Локальный --timeout-ms у ws heartbeat не перетирает глобальный timeoutMs подключения.
    const ws = fixture();
    let wsCfg: ConnectionConfig | undefined;
    assert.equal(
      await runCli(["ws", "heartbeat", "--timeout-ms", "500"], ws.io, {
        ...ws.dependencies,
        createRuntime: (loaded) => {
          wsCfg = loaded;
          return ws.runtime;
        },
      }),
      0,
    );
    assert.equal(ws.state.calls[0]?.args.timeoutMs, 500);
    assert.equal(wsCfg?.timeoutMs, config.timeoutMs);
  } finally {
    if (prevLimit === undefined) delete process.env.WTCTL_OUTPUT_LIMIT_BYTES;
    else process.env.WTCTL_OUTPUT_LIMIT_BYTES = prevLimit;
    if (prevTimeout === undefined) delete process.env.WTCTL_TIMEOUT_MS;
    else process.env.WTCTL_TIMEOUT_MS = prevTimeout;
    await rm(dir, { recursive: true, force: true });
  }

  // Подсказки и справка: wtctl script -> exec, переменные в --help, exec на Windows, schema и agent cancel --role.
  for (const argv of [
    ["script", "run"],
    ["help", "script"],
  ]) {
    const sf = fixture();
    assert.equal(await runCli(argv, sf.io, sf.dependencies), 2);
    assert.match(JSON.parse(sf.state.stderr).error.hint ?? "", /Похожие: exec\./);
  }
  const helpOut = (await runLocal(["--help"])).stdout;
  assert.match(helpOut, /WTCTL_URL.*WTCTL_USERNAME.*WTCTL_PASSWORD/);
  assert.match(helpOut, /--output-limit-bytes.*--timeout-ms/s);
  const execHelp = cliHelp("exec") as { usage: string[]; notes: string[] };
  assert.match(execHelp.usage[0]!, /--input-file/);
  assert.match(execHelp.usage[1]!, /--stdin/);
  assert.ok(execHelp.notes.some((n) => /Windows.*wtctl\.cmd/.test(n)));
  assert.match(
    (cliHelp("schema") as { usage: string[] }).usage[0]!,
    /wtctl schema \[ТИП\] \[--url АДРЕС\]/,
  );
  const roleRun = fixture();
  assert.equal(
    await runCli(
      ["agent", "cancel", "3102754751613348050", "--role", "bad role"],
      roleRun.io,
      roleRun.dependencies,
    ),
    2,
  );
  assert.match(JSON.parse(roleRun.state.stderr).error.message, /--role=/);
});
