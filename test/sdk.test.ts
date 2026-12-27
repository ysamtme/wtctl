import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import {
  HcmClient,
  HcmCleanupError,
  HcmOperationError,
  HcmStoredResultError,
  describeHcmOperation,
  getCleanupError,
  toDecimalId,
  toHexId,
  unwrap,
  withHcmClient,
  type HcmResult,
  type HcmSdkRuntime,
  type MissingDeletedObjectData,
  type ObjectData,
} from "../src/sdk.js";
import { HcmError } from "../src/errors.js";
import { errorInFrontendTerms } from "../src/frontend-names.js";
import { maxLogTailBytes } from "../src/logs.js";
import { WsHcmApiError } from "../src/protocol/error.js";
import { escapeXml, findXmlNode, parseXml } from "../src/protocol/xml.js";
import { ResultStore } from "../src/results.js";
import type { ConnectionConfig, OperationDefinition, OperationResult } from "../src/contracts.js";
import type { PatchedObjectData, PatchPreviewData } from "../src/objects.js";
import { fakeRuntime, refusal, scratchRuntimeDir } from "./fake-server.js";

const config: ConnectionConfig = {
  name: "synthetic",
  baseUrl: "http://synthetic.invalid/",
  timeoutMs: 1000,
  maxResponseBytes: 65536,
  outputLimitBytes: 4096,
  runtimeDir: scratchRuntimeDir,
  permissions: { write: false, execute: false },
};
const meta = { operationId: "synthetic.operation", connection: "synthetic", durationMs: 1 };
const definition: OperationDefinition = {
  id: "synthetic.operation",
  group: "synthetic",
  title: "Synthetic",
  description: "Synthetic fixture",
  effect: "read",
  inputSchema: { type: "object" },
};
function fixture() {
  const calls: { id: string; args: unknown }[] = [];
  let closes = 0;
  const runtime: HcmSdkRuntime = {
    listOperations: () => ({ operations: [definition], total: 1 }),
    describe: () => definition,
    call: async (id, args = {}) => {
      calls.push({ id, args });
      return { ok: true, data: { fixture: true }, meta: { ...meta, operationId: id } };
    },
    close: async () => {
      closes++;
    },
  };
  return { runtime, client: new HcmClient(runtime), calls, closes: () => closes };
}

const cases: {
  name: string;
  run: (client: HcmClient) => Promise<OperationResult>;
  id: string;
  args: unknown;
}[] = [
  { name: "status", run: (c) => c.status(), id: "runtime.status", args: {} },
  {
    name: "structured query",
    run: (c) =>
      c.query({ catalog: "collaborators", where: { code: "synthetic" }, fields: ["id"], limit: 1 }),
    id: "runtime.query",
    args: { catalog: "collaborators", where: { code: "synthetic" }, fields: ["id"], limit: 1 },
  },
  {
    name: "raw query",
    run: (c) => c.query({ query: "(1)", startPosition: 2 }),
    id: "runtime.query",
    args: { query: "(1)", startPosition: 2 },
  },
  {
    name: "get",
    run: (c) => c.get({ type: "collaborator", id: "9007199254740993", fields: ["id"] }),
    id: "objects.get",
    args: { type: "collaborator", id: "9007199254740993", fields: ["id"] },
  },
  {
    name: "ID-only get",
    run: (c) => c.get({ id: "9007199254740993" }),
    id: "objects.get",
    args: { id: "9007199254740993" },
  },
  {
    name: "create",
    run: (c) =>
      c.create({
        type: "education_mode",
        data: { name: "Synthetic" },
        dbName: "wt_data",
        formUrl: "x-local://wtv/wtv_education_mode.xmd",
      }),
    id: "objects.create",
    args: {
      type: "education_mode",
      data: { name: "Synthetic" },
      dbName: "wt_data",
      formUrl: "x-local://wtv/wtv_education_mode.xmd",
    },
  },
  {
    name: "patch",
    run: (c) =>
      c.patch({
        url: "x-local://wt_data/synthetic.xml",
        patch: [{ op: "set", path: "name", value: "Changed" }],
        expectedFingerprint: "synthetic",
        preview: true,
      }),
    id: "objects.patch",
    args: {
      url: "x-local://wt_data/synthetic.xml",
      patch: [{ op: "set", path: "name", value: "Changed" }],
      expectedFingerprint: "synthetic",
      preview: true,
    },
  },
  {
    name: "delete",
    run: (c) =>
      c.delete({ type: "education_mode", id: "1", permanent: true, catalog: "education_modes" }),
    id: "objects.delete",
    args: { type: "education_mode", id: "1", permanent: true, catalog: "education_modes" },
  },
  {
    name: "schema",
    run: (c) =>
      c.schema({
        type: "education_mode",
        search: "name",
        path: "doc_info",
        origin: ["own"],
        kind: "9007199254740993",
        include: ["methods"],
        language: "english",
        limit: 5,
        cursor: 2,
      }),
    id: "schema.get",
    args: {
      type: "education_mode",
      search: "name",
      path: "doc_info",
      origin: ["own"],
      kind: "9007199254740993",
      include: ["methods"],
      language: "english",
      limit: 5,
      cursor: 2,
    },
  },
  {
    name: "types",
    run: (c) => c.types({ search: "collab", limit: 5, cursor: 2 }),
    id: "schema.types",
    args: { search: "collab", limit: 5, cursor: 2 },
  },
  {
    name: "rpc",
    run: (c) =>
      c.rpc({
        library: "tools",
        method: "synthetic",
        arguments: [{ valueType: "integer", lexicalValue: "9007199254740993" }],
        async: true,
      }),
    id: "rpc.call",
    args: {
      library: "tools",
      method: "synthetic",
      arguments: [{ valueType: "integer", lexicalValue: "9007199254740993" }],
      async: true,
    },
  },
  {
    name: "RPC discovery",
    run: (c) => c.listRpc({ query: "version", library: "tools", all: true, limit: 10 }),
    id: "rpc.list",
    args: { query: "version", library: "tools", all: true, limit: 10 },
  },
  {
    name: "RPC target contract",
    run: (c) => c.describeRpc("tools.get_version", { source: true }),
    id: "rpc.describe",
    args: { targetId: "tools.get_version", source: true },
  },
  {
    name: "execute",
    run: (c) => c.execute("RESULT=[{value:42}];"),
    id: "execute.script",
    args: { code: "RESULT=[{value:42}];" },
  },
  {
    name: "runAgent",
    run: (c) => c.runAgent({ id: "0x1", objectId: "0x2", wait: false, allowConcurrent: true }),
    id: "agents.run",
    args: { id: "0x1", objectId: "0x2", wait: false, allowConcurrent: true },
  },
  {
    name: "agentStatus",
    run: (c) => c.agentStatus({ id: "0x1", threadId: "3102754751613348050", status: "running" }),
    id: "agents.status",
    args: { id: "0x1", threadId: "3102754751613348050", status: "running" },
  },
  {
    name: "cancelAgent",
    run: (c) => c.cancelAgent({ threadId: "3102754751613348050", roleUID: "role-1" }),
    id: "agents.cancel",
    args: { threadId: "3102754751613348050", roleUID: "role-1" },
  },
  {
    name: "execute with params",
    run: (c) => c.execute("RESULT=[PARAMS.n];", { n: 42 }),
    id: "execute.script",
    args: { code: "RESULT=[PARAMS.n];", params: { n: 42 } },
  },
  {
    name: "batch",
    run: (c) =>
      c.batch({
        steps: [
          { id: "objects.get", args: { type: "collaborator", id: "1" }, as: "person" },
          {
            id: "objects.patch",
            args: { id: { $ref: "person.data.id" }, patch: { name: "Changed" } },
          },
        ],
        stopOnError: true,
      }),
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
    name: "result export",
    run: (c) => c.exportResult({ resultId: "synthetic-result", path: "out.json" }),
    id: "results.export",
    args: { resultId: "synthetic-result", path: "out.json" },
  },
  {
    name: "result read",
    run: (c) =>
      c.readResult({ resultId: "synthetic-result", offset: 10, limit: 20, format: "json" }),
    id: "results.read",
    args: { resultId: "synthetic-result", offset: 10, limit: 20, format: "json" },
  },
  {
    name: "file upload",
    run: (c) =>
      c.uploadFile({
        filename: "synthetic.bin",
        data: { base64: "AP8=" },
        contentType: "application/octet-stream",
      }),
    id: "web.pages.uploadFile",
    args: {
      filename: "synthetic.bin",
      data: { base64: "AP8=" },
      contentType: "application/octet-stream",
    },
  },
  {
    name: "full generic call",
    run: (c) =>
      c.call("native.lds.loadDoc", {
        url: "x-local://wt_data/synthetic.xml",
        useBinaryResponse: true,
      }),
    id: "native.lds.loadDoc",
    args: { url: "x-local://wt_data/synthetic.xml", useBinaryResponse: true },
  },
  {
    name: "log listing",
    run: (c) =>
      c.listLogs({ type: "xhttp", nameContains: "http", startDate: "2026-09-30", limit: 10 }),
    id: "logs.list",
    args: { type: "xhttp", nameContains: "http", startDate: "2026-09-30", limit: 10 },
  },
  {
    name: "log reading",
    run: (c) => c.readLog({ file: "xhttp_2026-09-30.log", tailBytes: 1024 }),
    id: "logs.read",
    args: { file: "xhttp_2026-09-30.log", tailBytes: 1024 },
  },
  {
    name: "log search",
    run: (c) =>
      c.searchLogs({
        file: "xhttp_2026-09-30.log",
        level: "error",
        expectedFingerprint: "synthetic",
      }),
    id: "logs.search",
    args: { file: "xhttp_2026-09-30.log", level: "error", expectedFingerprint: "synthetic" },
  },
  {
    name: "log following",
    run: (c) => c.followLog({ file: "xhttp_2026-09-30.log", cursor: "opaque" }),
    id: "logs.follow",
    args: { file: "xhttp_2026-09-30.log", cursor: "opaque" },
  },
];
test("типизированные сокращения сохраняют документированные ID операций и имена аргументов в протоколе", async () => {
  for (const entry of cases) {
    const f = fixture();
    const result = await entry.run(f.client);
    assert.deepEqual(f.calls, [{ id: entry.id, args: entry.args }], entry.name);
    assert.equal(result.ok, true, entry.name);
    assert.equal(f.closes(), 0, entry.name);
  }
});

test("обзор и явное закрытие используют один и тот же переданный runtime", async () => {
  const f = fixture();
  assert.equal(f.client.runtime, f.runtime);
  assert.equal(f.client.describe(definition.id), definition);
  assert.equal(f.client.listOperations().operations[0], definition);
  await f.client.close();
  assert.equal(f.closes(), 1);
  assert.equal(f.calls.length, 0);
});

test("unwrap возвращает полное типизированное значение и сохраняет точный исход записи и частичные исходы", () => {
  const success: HcmResult<ObjectData<{ id: string; name: string }>> = {
    ok: true,
    data: {
      id: "9007199254740993",
      type: "education_mode",
      url: "x-local://wt_data/synthetic.xml",
      data: { id: "9007199254740993", name: "Synthetic" },
      fingerprint: "synthetic",
    },
    meta,
  };
  const typed: ObjectData<{ id: string; name: string }> = unwrap(success);
  assert.equal(typed.data.id, "9007199254740993");
  const failed: OperationResult = {
    ok: false,
    data: {
      results: [{ ok: true, data: { id: "1", mutationOutcome: "confirmed" } }, { ok: false }],
    },
    error: {
      code: "BATCH_FAILED",
      message: "Partial failure",
      mutationOutcome: "indeterminate",
      details: { mutationId: "synthetic-mutation" },
      hint: "Inspect state.",
    },
    meta,
  };
  assert.throws(
    () => unwrap(failed),
    (error: unknown) => {
      assert.ok(error instanceof HcmOperationError && error instanceof HcmError);
      assert.equal(error.result, failed);
      assert.equal(error.code, "BATCH_FAILED");
      assert.equal(error.mutationOutcome, "indeterminate");
      assert.deepEqual(error.details, { mutationId: "synthetic-mutation" });
      assert.equal(Object.keys(error).includes("result"), false);
      assert.doesNotMatch(JSON.stringify(error), /"results"/);
      return true;
    },
  );
});

test("unwrap никогда не выдаёт сохранённый preview за полные типизированные данные", () => {
  for (const result of [
    {
      ok: true,
      data: { preview: { name: "partial" }, resultId: "synthetic-id" },
      meta: { ...meta, truncated: true, resultId: "synthetic-id" },
    },
    {
      ok: true,
      data: { preview: "partial", resultId: "synthetic-id" },
      meta: { ...meta, truncated: true },
    },
  ] satisfies OperationResult[])
    assert.throws(
      () => unwrap(result),
      (error: unknown) => {
        assert.ok(error instanceof HcmStoredResultError);
        assert.equal(error.resultId, "synthetic-id");
        assert.equal(error.result, result);
        assert.equal(error.code, "RESULT_STORED");
        assert.equal(error.name, "HcmStoredResultError");
        assert.match(error.hint ?? "", /readResult.*exportResult.*outputLimitBytes/s);
        assert.doesNotMatch(error.hint ?? "", /results\.|hcm_/);
        return true;
      },
    );
  assert.throws(
    () => unwrap({ ok: true, data: { preview: "partial" }, meta: { ...meta, truncated: true } }),
    (error: unknown) => error instanceof HcmOperationError && error.code === "RESULT_TRUNCATED",
  );
});

function pagedClient(pages: Record<number, OperationResult>) {
  const starts: unknown[] = [];
  const client = new HcmClient({
    ...fixture().runtime,
    call: async (_id, args = {}) => {
      starts.push(args.startPosition);
      return pages[Number(args.startPosition ?? 0)]!;
    },
  });
  return { client, starts };
}
const page = (data: Record<string, unknown>): OperationResult => ({ ok: true, data, meta });

test("queryRows выдаёт строки всех страниц по порядку и сам передаёт nextStartPosition", async () => {
  const { client, starts } = pagedClient({
    0: page({ items: [{ id: "1" }, { id: "2" }], total: 3, nextStartPosition: 2 }),
    2: page({ items: [{ id: "3" }], total: 3 }),
  });
  const rows = [];
  for await (const row of client.queryRows({ catalog: "collaborators", limit: 2 })) rows.push(row);
  assert.deepEqual(rows, [{ id: "1" }, { id: "2" }, { id: "3" }]);
  assert.deepEqual(starts, [undefined, 2]);
});

test("queryRows бросает ошибку на неполной странице и когда сохранённый ответ недоступен", async () => {
  const incomplete = pagedClient({
    0: page({ items: [{ id: "1" }], nextStartPosition: 1 }),
    1: page({ items: [], incomplete: true, hint: "Подсказка сервера." }),
  });
  const rows: unknown[] = [];
  await assert.rejects(
    async () => {
      for await (const row of incomplete.client.queryRows({ query: "for $e in x return $e" }))
        rows.push(row);
    },
    (error: unknown) =>
      error instanceof HcmOperationError &&
      error.code === "QUERY_INCOMPLETE" &&
      error.hint === "Подсказка сервера.",
  );
  assert.deepEqual(rows, [{ id: "1" }]);
  const missingStored = new HcmClient({
    ...fixture().runtime,
    call: async (id) =>
      id === "results.read"
        ? {
            ok: false,
            error: { code: "RESULT_NOT_FOUND", message: "Нет результата." },
            meta: { ...meta, operationId: id },
          }
        : {
            ok: true,
            data: { preview: [], resultId: "synthetic-id" },
            meta: { ...meta, truncated: true, resultId: "synthetic-id" },
          },
  });
  await assert.rejects(
    missingStored.queryRows({ catalog: "collaborators" }).next(),
    HcmStoredResultError,
  );
});

test("queryRows прозрачно дочитывает сохранённую в ResultStore страницу и продолжает обход", async () => {
  const wide = "w".repeat(600);
  const { runtime } = fakeRuntime(
    {
      "native.lds.xQuery": (args) => {
        const start = Number(args.startPos ?? 0);
        if (start === 0) {
          return {
            Data: {
              collaborator: [
                { id: "1", note: wide },
                { id: "2", note: wide },
              ],
            },
            TotalCount: "3",
            EOF: "false",
          };
        }
        return {
          Data: { collaborator: [{ id: "3", note: "short" }] },
          TotalCount: "3",
          EOF: "true",
        };
      },
    },
    { outputLimitBytes: 1024 },
  );
  const client = new HcmClient(runtime);
  try {
    // Прямой query уходит в ResultStore, а queryRows дочитывает все три строки без ошибки.
    const raw = await client.query({ catalog: "collaborators", limit: 2 });
    assert.equal(raw.meta.truncated, true);
    const rows: { id: string; note: string }[] = [];
    for await (const row of client.queryRows<{ id: string; note: string }>({
      catalog: "collaborators",
      limit: 2,
    })) {
      rows.push(row);
    }
    assert.deepEqual(
      rows.map((r) => r.id),
      ["1", "2", "3"],
    );
  } finally {
    await client.close();
  }
});

test("client.rpc типизирует синхронный ответ как { value: T } и асинхронный как { TrackingID }", async () => {
  const client = new HcmClient({
    ...fixture().runtime,
    call: async (_id, args = {}) => ({
      ok: true,
      data: args.async ? { TrackingID: "t-42" } : { value: "2025.1.1171" },
      meta,
    }),
  });
  const syncResult = unwrap(
    await client.rpc<string>({ library: "tools", method: "get_version", arguments: ["wtv"] }),
  );
  const version: string = syncResult.value;
  assert.equal(version, "2025.1.1171");
  const explicitSync = unwrap(
    await client.rpc<string>({ library: "tools", method: "get_version", async: false }),
  );
  const explicitVersion: string = explicitSync.value;
  assert.equal(explicitVersion, "2025.1.1171");
  const asyncResult = unwrap(await client.rpc({ library: "tools", method: "heavy", async: true }));
  const trackingId: string = asyncResult.TrackingID;
  assert.equal(trackingId, "t-42");
  const dynamicInput: { library: string; method: string; async?: boolean } = {
    library: "tools",
    method: "get_version",
    async: false,
  };
  const dynamicResult = unwrap(await client.rpc<string>(dynamicInput));
  assert.equal(
    "value" in dynamicResult ? dynamicResult.value : dynamicResult.TrackingID,
    "2025.1.1171",
  );
});

test("SDK в области закрывается ровно один раз после успеха и после сбоя операции", async () => {
  const f = fixture();
  assert.equal(
    await f.client.use(async (client) => {
      await client.status();
      return "complete";
    }),
    "complete",
  );
  assert.equal(f.closes(), 1);
  const g = fixture();
  const primary = new HcmError("SYNTHETIC_FAILURE", "Synthetic operation failure.");
  await assert.rejects(
    g.client.use(async () => {
      throw primary;
    }),
    (error: unknown) => error === primary,
  );
  assert.equal(g.closes(), 1);
});

test("сбой очистки сохраняет успешное значение и скрывает текст ошибки транспорта", async () => {
  const f = fixture();
  f.runtime.close = async () => {
    throw new Error("synthetic-private-transport-value");
  };
  const value = { applied: true, id: "9007199254740993" };
  await assert.rejects(
    f.client.use(async () => value),
    (error: unknown) => {
      assert.ok(error instanceof HcmCleanupError);
      assert.equal(error.value, value);
      assert.equal(error.code, "CLEANUP_FAILED");
      assert.equal(error.details?.operationSucceeded, true);
      assert.doesNotMatch(
        JSON.stringify(error),
        /synthetic-private-transport-value|9007199254740993/,
      );
      return true;
    },
  );
});

test("сбой операции и очистки сохраняет исходную ошибку, частичные результаты и вторичные свидетельства", async () => {
  const f = fixture();
  f.runtime.close = async () => {
    throw new Error("synthetic-private-cleanup");
  };
  const result: OperationResult = {
    ok: false,
    data: { completed: 1 },
    error: { code: "WRITE_UNKNOWN", message: "Inspect write", mutationOutcome: "indeterminate" },
    meta,
  };
  const primary = new HcmOperationError(result);
  await assert.rejects(
    f.client.use(async () => {
      throw primary;
    }),
    (error: unknown) => {
      assert.equal(error, primary);
      assert.equal(primary.result, result);
      assert.equal(primary.cleanupError?.code, "CLEANUP_FAILED");
      assert.equal(getCleanupError(error), primary.cleanupError);
      assert.doesNotMatch(JSON.stringify(error), /synthetic-private-cleanup|"completed"/);
      return true;
    },
  );
  for (const original of [
    Object.freeze(new Error("Synthetic frozen operation")),
    "synthetic-primitive-error",
  ]) {
    await assert.rejects(
      f.client.use(async () => {
        throw original;
      }),
      (error: unknown) => {
        assert.ok(error instanceof AggregateError);
        assert.equal(error.errors[0], original);
        assert.equal(getCleanupError(error)?.code, "CLEANUP_FAILED");
        return true;
      },
    );
  }
  assert.equal(getCleanupError(null), undefined);
  assert.equal(getCleanupError({ cleanupError: "bad" }), undefined);
  await assert.rejects(
    f.client.use(async () => result),
    (error: unknown) => {
      assert.ok(error instanceof HcmOperationError);
      assert.equal(error.result, result);
      assert.equal(error.mutationOutcome, "indeterminate");
      assert.equal(getCleanupError(error)?.code, "CLEANUP_FAILED");
      return true;
    },
  );
});

test("withHcmClient не расширяет права подключения и не отправляет запрещённую запись", async () => {
  let requests = 0;
  const options = {
    ...config,
    fetch: async () => {
      requests++;
      throw new Error("Unexpected network call");
    },
  };
  await withHcmClient(options, async (client) => {
    const write = await client.create({ type: "education_mode", data: { name: "Denied" } });
    assert.equal(write.error?.code, "WRITE_DISABLED");
    assert.equal(write.error?.mutationOutcome, "not_sent");
    const execute = await client.execute("RESULT=[{value:1}];");
    assert.equal(execute.error?.code, "EXECUTE_DISABLED");
    assert.deepEqual(
      (client.runtime as { config?: ConnectionConfig }).config?.permissions,
      config.permissions,
    );
  });
  assert.equal(requests, 0);
});

test("типизированный status возвращает версию подключённого сервера, а очистка в области принимает HTTP 500 при выходе", async () => {
  const methods: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const method = /<soap:Body><([A-Za-z0-9]+)/.exec(String(init?.body ?? ""))?.[1];
    if (!method) {
      assert.equal(new URL(String(input)).pathname, "/loggedoff.html");
      return new Response("", { status: 500 });
    }
    methods.push(method);
    const payload =
      method === "OpenSession"
        ? "<SessionID>42</SessionID>"
        : method === "CallMethod"
          ? '<ResultData><Result VALUE-TYPE="string">2025.2.1535.synthetic</Result></ResultData>'
          : "";
    return new Response(
      '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope/"><soap:Body><' +
        method +
        'Response xmlns="http://www.datex-soft.com/">' +
        payload +
        "</" +
        method +
        "Response></soap:Body></soap:Envelope>",
      {
        headers: {
          "content-type": "application/soap+xml",
          "set-cookie": "SessionID=synthetic; Path=/",
        },
      },
    );
  };
  const status = await withHcmClient(
    { ...config, username: "synthetic-account", password: "synthetic-only", fetch },
    async (client) => unwrap(await client.status()),
  );
  assert.deepEqual(Object.keys(status).sort(), [
    "baseUrl",
    "connection",
    "operationCount",
    "permissions",
    "version",
  ]);
  assert.equal(status.connection, config.name);
  assert.equal(status.version, "2025.2.1535.synthetic");
  assert.ok(status.operationCount > 0);
  assert.deepEqual(status.permissions, config.permissions);
  assert.deepEqual(methods, ["OpenSession", "CallMethod", "CallMethod", "CloseSession"]);
});

test("ObjectTarget допускает dbName только с id и отклоняет сочетание url с dbName на этапе типов", () => {
  const f = fixture();
  const byId = () => f.client.get({ id: "42", dbName: "trash" });
  const byUrl = () => f.client.get({ url: "x-local://trash/objects/0000/42.xml" });
  const bothIdAndUrl = () => f.client.get({ url: "x-local://trash/objects/0000/42.xml", id: "42" });
  const invalid = () =>
    // @ts-expect-error url и dbName вместе запрещены в runtime и в типе ObjectTarget.
    f.client.get({ url: "x-local://trash/objects/0000/42.xml", dbName: "trash" });
  assert.equal(typeof byId, "function");
  assert.equal(typeof byUrl, "function");
  assert.equal(typeof bothIdAndUrl, "function");
  assert.equal(typeof invalid, "function");
});

test("методы SDK допускают необязательный undefined, но отклоняют обязательный и лишний ключ", async () => {
  const { runtime } = fakeRuntime(
    {
      "native.lds.loadDoc": { kind: "binary", bytes: Buffer.from("<sample><id>42</id></sample>") },
    },
    { permissions: { write: false, execute: false } },
  );
  const client = new HcmClient(runtime);
  try {
    assert.equal((await client.get({ id: "42", fields: undefined } as never)).ok, true);
    assert.notEqual(
      (await client.readLog({ file: "xhttp.log", tailBytes: undefined } as never)).error?.code,
      "INVALID_ARGUMENT",
    );
    assert.equal(
      (await runtime.call("logs.read", { file: undefined })).error?.code,
      "INVALID_ARGUMENT",
    );
    assert.equal(
      (await runtime.call("logs.read", { file: "xhttp.log", extra: undefined })).error?.code,
      "INVALID_ARGUMENT",
    );
  } finally {
    await runtime.close();
  }
});

test("ошибки и подсказки HcmClient и describeHcmOperation называют методы SDK, а HcmOperationError скрывает operationError", async () => {
  const { runtime } = fakeRuntime(
    {
      "native.lds.loadDoc": {
        kind: "binary",
        bytes: Buffer.from('<group SPXML-FORM="x-local://wtv/wtv_group.xmd"><id>1</id></group>'),
      },
      "native.spxml2.getForm": '<SPXML-FORM><group><id TYPE="integer"/></group></SPXML-FORM>',
      "native.lds.xQuery": {
        Data: { collaborator: [{ id: "1", note: "x".repeat(2000) }] },
        TotalCount: "1",
        EOF: "true",
      },
    },
    { outputLimitBytes: 1024, permissions: { write: true, execute: false } },
  );
  const client = new HcmClient(runtime);
  try {
    const badArg = await client.get({ id: "" });
    assert.match(badArg.error?.hint ?? "", /describeHcmOperation/);
    assert.doesNotMatch(badArg.error?.hint ?? "", /api\.describe|wtctl /);

    const badField = await client.patch({ id: "1", patch: { missing_field: "X" }, preview: true });
    assert.match(badField.error?.hint ?? "", /client\.schema/);
    assert.doesNotMatch(badField.error?.hint ?? "", /schema\.get|wtctl /);

    assert.match((await client.call("logs.lst")).error?.hint ?? "", /listHcmOperations/);
    assert.throws(
      () => client.describe("logs.lst"),
      (e: any) => /listHcmOperations/.test(e.hint),
    );
    assert.throws(
      () => describeHcmOperation("api.describe"),
      (e: unknown) => e instanceof HcmError && /describeHcmOperation/.test(e.hint ?? ""),
    );

    const stored = await client.query({ catalog: "collaborators", limit: 1 });
    assert.equal(stored.meta.truncated, true);
    assert.match(
      (stored.data as { hint?: string }).hint ?? "",
      /client\.readResult.*client\.exportResult/,
    );

    const err = new HcmOperationError(badField);
    assert.equal(Object.keys(err).includes("operationError"), false);
    const inspected = inspect(err);
    assert.doesNotMatch(inspected, /operationError/);
    assert.equal(inspected.split(badField.error!.message).length - 1, 1);
    assert.deepEqual(err.toJSON(), badField.error);
  } finally {
    await client.close();
  }
});

test("client.readAllResult собирает сохранённый список, текст, объект и крупный элемент и уважает AbortSignal", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hcm-sdk-read-all-"));
  try {
    const { runtime } = fakeRuntime({}, { runtimeDir: dir, outputLimitBytes: 1024 });
    const client = new HcmClient(runtime);
    const store = new ResultStore(runtime.config);
    try {
      const list = Array.from({ length: 40 }, (_, i) => ({ id: String(i), v: "a".repeat(60) }));
      const text = Array.from({ length: 120 }, (_, i) => `строка ${i}`).join("\n");
      const payloads = [
        list,
        { items: list, total: list.length },
        text,
        { file: "xhttp.log", text },
        { id: "1", nested: { text: "z".repeat(2500), ok: true, n: 7, empty: null } },
        { items: [{ id: "big", body: "b".repeat(2000) }], total: 1 },
      ];
      for (const expected of payloads) {
        const { resultId } = await store.put(expected);
        assert.deepEqual(unwrap(await client.readAllResult(resultId)), expected);
      }
      assert.equal(
        (await client.readAllResult("00000000-0000-4000-8000-000000000000")).error?.code,
        "RESULT_NOT_FOUND",
      );
      const { resultId } = await store.put({ ok: true });
      assert.equal(
        (await client.readAllResult(resultId, { signal: AbortSignal.abort() })).error?.code,
        "ABORTED",
      );
    } finally {
      await client.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const xhttpReportXml = (size: number) =>
  `<data><rs><r><cs>${["Лог", "02.10.2026", "xhttp_2026-10-02.log", String(size), "xhttp", "false", "x-local://Logs/xhttp_2026-10-02.log"].map((v) => `<c><t>${escapeXml(v)}</t></c>`).join("")}</cs></r></rs></data>`;
const soapEnvelope = (method: string, body = "") =>
  `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope/"><soap:Body><${method}Response>${body}</${method}Response></soap:Body></soap:Envelope>`;
const jsonScriptResult = (field: string, json: string) => ({
  Result: {
    "@_VALUE-TYPE": "Object",
    error: { "@_VALUE-TYPE": "integer", "#text": "0" },
    total: { "@_VALUE-TYPE": "integer", "#text": "1" },
    ticks: { "@_VALUE-TYPE": "integer", "#text": "2" },
    columns: { "@_VALUE-TYPE": "Array" },
    data: { "@_VALUE-TYPE": "Object" },
    result: {
      "@_VALUE-TYPE": "Array",
      e: { "@_VALUE-TYPE": "Object", [field]: { "@_VALUE-TYPE": "string", "#text": json } },
    },
  },
});

test("client.executeJson сохраняет типы JSON, проверяет ES6 до отправки, дочитывает большой ответ и держит confirmed", async () => {
  const payload = { n: 42, f: 3.5, yes: true, no: false, empty: null, list: [1, false, null] };
  let captured = "";
  const { runtime, server } = fakeRuntime(
    {
      "web.rpc.call": (args) => {
        const xml = String((args.args as [{ lexicalValue: { xml: string } }])[0].lexicalValue.xml);
        captured = String(findXmlNode(parseXml(xml), "script") ?? "");
        const field = /__wtctl_json_[a-f0-9]{32}/.exec(captured)?.[0] ?? "__wtctl_json";
        const json = captured.includes("BIG")
          ? JSON.stringify({ big: "x".repeat(3000), count: 5 })
          : captured.includes("SCALAR_NULL")
            ? "null"
            : captured.includes("SCALAR_FALSE")
              ? "false"
              : captured.includes("SCALAR_ZERO")
                ? "0"
                : captured.includes("SCALAR_EMPTY")
                  ? '""'
                  : JSON.stringify(payload);
        return jsonScriptResult(field, json);
      },
    },
    { outputLimitBytes: 1024, permissions: { write: false, execute: true } },
  );
  const client = new HcmClient(runtime);
  try {
    const res = unwrap(
      await client.executeJson<typeof payload>("var x = PARAMS.n\nRESULT = { n: x } // c", {
        n: 42,
      }),
    );
    assert.deepEqual(res.result, payload);
    assert.equal(captured.split("\n").length, 3);

    for (const [tag, expected] of [
      ["NULL", null],
      ["FALSE", false],
      ["ZERO", 0],
      ["EMPTY", ""],
    ] as const)
      assert.equal(unwrap(await client.executeJson(`RESULT = SCALAR_${tag};`)).result, expected);

    // Невалидный/пробельный code, готовый AbortSignal и ES6 не уходят на сервер (not_sent).
    const before = server.calls.length;
    assert.equal(
      (await client.executeJson("x", undefined, { signal: AbortSignal.abort() })).error?.code,
      "ABORTED",
    );
    for (const badCode of ["", "   \n\t", { code: "x" } as unknown as string])
      assert.equal((await client.executeJson(badCode)).error?.code, "INVALID_ARGUMENT");
    const es6 = await client.executeJson("var a = 1;\nconst b = 2;\nRESULT = a;");
    assert.equal(es6.error?.code, "SCRIPT_FAILED");
    assert.equal(es6.error?.mutationOutcome, "not_sent");
    assert.equal(es6.error?.details?.line, 2);
    assert.equal(server.calls.length, before);

    const large = unwrap(await client.executeJson<{ big: string; count: number }>("RESULT = BIG;"));
    assert.equal(large.result.count, 5);
    assert.equal(large.result.big.length, 3000);
  } finally {
    await client.close();
  }

  // При execute:false — EXECUTE_DISABLED; перевод имён в executeJson выполняется один раз (без двойного оборачивания).
  const roExec = fakeRuntime({}, { permissions: { write: false, execute: false } });
  try {
    assert.equal(
      (await new HcmClient(roExec.runtime).executeJson("RESULT = 1;")).error?.code,
      "EXECUTE_DISABLED",
    );
  } finally {
    await roExec.runtime.close();
  }
  const idempotent = new HcmClient({
    ...fixture().runtime,
    call: async () => ({
      ok: false,
      error: { code: "PLATFORM_HTTP", message: "Сбой native.lds.loadDoc.", hint: "rpc.describe" },
      meta,
    }),
  });
  const once = await idempotent.executeJson("RESULT = 1;");
  assert.equal(once.error?.message, 'Сбой client.call("native.lds.loadDoc").');
  assert.equal(
    errorInFrontendTerms(once, "sdk").error?.message,
    'Сбой client.call("native.lds.loadDoc").',
  );

  // Некорректный JSON, подмена поля-маркера и сбой дочитывания сохраняют mutationOutcome: confirmed.
  const broken = new HcmClient({
    ...fixture().runtime,
    call: async (id, args) => {
      if (id === "results.read")
        return { ok: false, error: { code: "RESULT_NOT_FOUND", message: "нет" }, meta };
      const src = String((args as { code?: string })?.code ?? "");
      const field = /__wtctl_json_[a-f0-9]+/.exec(src)?.[0] ?? "__wtctl_json";
      if (src.includes("TRUNC"))
        return {
          ok: true,
          data: { preview: {}, resultId: "res-lost" },
          meta: { ...meta, operationId: id, truncated: true, resultId: "res-lost" },
        };
      return {
        ok: true,
        data: {
          result: [{ [src.includes("SPOOF") ? "__wtctl_json" : field]: "{broken" }],
          executionId: "hcm_inline_1",
        },
        meta: { ...meta, operationId: id },
      };
    },
  });
  for (const src of ["RESULT = {};", "RESULT = SPOOF;", "RESULT = TRUNC;"]) {
    const err = (await broken.executeJson(src)).error;
    assert.equal(err?.mutationOutcome, "confirmed", src);
    assert.equal(err?.code, src.includes("TRUNC") ? "RESULT_NOT_FOUND" : "SCRIPT_RESPONSE");
  }
  const unionInput: string | { code: string; params?: object } = "RESULT = [];";
  assert.equal((await broken.execute(unionInput)).ok, true);
});

test("client.searchLogEvents листает страницы по имени типа, повторяет LOG_READ_UNAVAILABLE и проверяет границы", async () => {
  const body = "10:00:01 [T:1] Error one\n10:00:02 [T:1] Error two\n10:00:03 [T:1] Error three";
  const size = Buffer.byteLength(body);
  let loadCalls = 0;
  const { runtime } = fakeRuntime(
    {
      "native.rpc.call": (args) => {
        if (args.target === "tools_report.server_log_report")
          return { valueType: "string", lexicalValue: xhttpReportXml(size) };
        if (++loadCalls <= 2) throw refusal("CallMethod", 500);
        return {
          valueType: "string",
          lexicalValue: `Показано последние ${size} байт файла. Для просмотра всего файла его нужно сохранить.\n${body}`,
        };
      },
    },
    { logBusyMs: 1, outputLimitBytes: 16384 },
  );
  const client = new HcmClient(runtime);
  try {
    for (const bad of [
      { file: "xhttp", maxRetries: -1 },
      { file: "xhttp", retryDelayMs: 999999 },
    ]) {
      await assert.rejects(
        async () => {
          for await (const _e of client.searchLogEvents(bad)) void _e;
        },
        (e: unknown) => e instanceof HcmError && e.code === "INVALID_ARGUMENT",
      );
    }
    const events: string[] = [];
    for await (const e of client.searchLogEvents({
      file: "xhttp",
      level: "error",
      limit: 2,
      maxRetries: 2,
      retryDelayMs: 1,
    }))
      events.push(e.text);
    assert.deepEqual(events, ["Error one", "Error two", "Error three"]);
  } finally {
    await client.close();
  }

  // Фиксация file и expectedFingerprint, LOG_CHANGED и отмена по AbortSignal в паузе повтора.
  const seen: Record<string, unknown>[] = [];
  const ac = new AbortController();
  let page = 0;
  const paged = new HcmClient({
    ...fixture().runtime,
    call: async (_id, args = {}) => {
      seen.push(args);
      if (++page === 1)
        return {
          ok: true,
          data: {
            file: "xhttp_2026-10-02.log",
            events: [{ sequence: 1, level: "error", text: "first" }],
            totalEvents: 2,
            matches: 2,
            fingerprint: "fp-1",
            tailOnly: false,
            nextOffset: 1,
          },
          meta: { ...meta, operationId: "logs.search" },
        };
      if (args.text === "changed")
        return { ok: false, error: { code: "LOG_CHANGED", message: "Изменился." }, meta };
      setTimeout(() => ac.abort(), 5);
      return { ok: false, error: { code: "LOG_READ_UNAVAILABLE", message: "Занят." }, meta };
    },
  });
  const got: string[] = [];
  await assert.rejects(
    async () => {
      for await (const e of paged.searchLogEvents(
        { file: "xhttp", limit: 1, maxRetries: 3, retryDelayMs: 5000 },
        { signal: ac.signal },
      ))
        got.push(e.text);
    },
    (e: unknown) => e instanceof HcmError && e.code === "ABORTED",
  );
  assert.deepEqual(got, ["first"]);
  assert.equal(seen[1]?.file, "xhttp_2026-10-02.log");
  assert.equal(seen[1]?.expectedFingerprint, "fp-1");
  assert.equal("maxRetries" in (seen[0] ?? {}), false);

  page = 0;
  await assert.rejects(
    async () => {
      for await (const _e of paged.searchLogEvents({ file: "xhttp", text: "changed" })) void _e;
    },
    (e: unknown) => e instanceof HcmOperationError && e.code === "LOG_CHANGED",
  );
});

test("AbortSignal прерывает вызов HcmClient, readStoredPage и heartbeat без поломки следующего вызова", async () => {
  let fetchCalls = 0;
  let wsTerminated = false;
  const wsAc = new AbortController();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    fetchCalls++;
    const p = new URL(String(input)).pathname;
    if (p === "/loggedoff.html" || p.includes("logout")) return new Response("");
    if (p.endsWith("/main.htm"))
      return new Response('<script>gFaApp.webSessionToken="tok";</script>', {
        headers: { "set-cookie": "SessionID=ws; Path=/" },
      });
    const method = /<soap:Body><([A-Za-z0-9]+)/.exec(String(init?.body ?? ""))?.[1] ?? "CallMethod";
    if (method === "OpenSession")
      return new Response(soapEnvelope("OpenSession", "<SessionID>1</SessionID>"), {
        headers: { "content-type": "application/soap+xml", "set-cookie": "SessionID=1" },
      });
    if (method === "CloseSession")
      return new Response(soapEnvelope("CloseSession"), {
        headers: { "content-type": "application/soap+xml" },
      });
    if (fetchCalls === 2)
      return await new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener(
          "abort",
          () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          { once: true },
        ),
      );
    return new Response(
      soapEnvelope(
        "CallMethod",
        '<ResultData><Result VALUE-TYPE="string">2025.2</Result></ResultData>',
      ),
      { headers: { "content-type": "application/soap+xml" } },
    );
  };
  await withHcmClient(
    {
      ...config,
      username: "u",
      password: "p",
      permissions: { write: true, execute: false },
      fetch,
      webSocketFactory: () => {
        const s = Object.assign(new EventEmitter(), {
          readyState: 1,
          send: (_d: string, cb?: (err?: Error) => void) => {
            cb?.();
            setTimeout(() => wsAc.abort(), 5);
          },
          close: () => {
            s.readyState = 3;
            s.emit("close", 1000);
          },
          terminate: () => {
            wsTerminated = true;
            s.readyState = 3;
            s.emit("close", 1006);
          },
          pong: () => undefined,
        });
        setTimeout(() => s.emit("open"), 1);
        return s as never;
      },
    },
    async (client) => {
      const unsent = await client.delete(
        { id: "42", permanent: true },
        { signal: AbortSignal.abort() },
      );
      assert.equal(unsent.error?.mutationOutcome, "not_sent");
      assert.equal(fetchCalls, 0);

      const live = new AbortController();
      setTimeout(() => live.abort(), 10);
      assert.equal((await client.status({ signal: live.signal })).error?.code, "PLATFORM_HTTP");
      assert.equal(unwrap(await client.status()).version, "2025.2");

      assert.equal(
        (await client.heartbeat({ timeoutMs: 5000 }, { signal: wsAc.signal })).error?.code,
        "PLATFORM_HTTP",
      );
      assert.equal(wsTerminated, true);
    },
  );

  // Отмена во время чтения сохранённой страницы queryRows даёт ABORTED, а не RESULT_STORED.
  const qAc = new AbortController();
  const abortStored = new HcmClient({
    ...fixture().runtime,
    call: async (id) => {
      if (id === "runtime.query")
        return {
          ok: true,
          data: { preview: {}, resultId: "r-abort" },
          meta: { ...meta, operationId: id, truncated: true, resultId: "r-abort" },
        };
      qAc.abort();
      return { ok: true, data: { format: "json", text: '{"items":[{"id":"1"}]}' }, meta };
    },
  });
  await assert.rejects(
    async () => {
      for await (const _r of abortStored.queryRows({ catalog: "x" }, { signal: qAc.signal }))
        void _r;
    },
    (e: unknown) =>
      e instanceof HcmOperationError &&
      !(e instanceof HcmStoredResultError) &&
      e.code === "ABORTED",
  );
});

test("client.patch сужает тип preview:true, а delete с ignoreMissing:true ловит только отсутствие до удаления", async () => {
  const stub = new HcmClient({
    ...fixture().runtime,
    call: async () => ({
      ok: true,
      data: { preview: true, noop: false, changes: [], fingerprint: "fp1" },
      meta: { ...meta, operationId: "objects.patch" },
    }),
  });
  const preview: PatchPreviewData = unwrap(
    await stub.patch({ id: "1", patch: { name: "X" }, preview: true }),
  );
  const general: PatchedObjectData | PatchPreviewData = unwrap(
    await stub.patch({ id: "1", patch: { name: "Y" } }),
  );
  assert.equal(preview.preview, true);
  assert.equal(general.fingerprint, "fp1");

  // Отсутствующий объект (SOAP 500 и HTTP 500 на LoadDoc) → missing:true; неверные аргументы отклоняются до LoadDoc.
  for (const error of [
    refusal("native.lds.loadDoc", 500),
    new WsHcmApiError("http", "500", { operation: "LoadDoc", status: 500 }),
  ]) {
    const { runtime, server } = fakeRuntime(
      {
        "native.lds.loadDoc": () => {
          throw error;
        },
      },
      { permissions: { write: true, execute: false } },
    );
    const client = new HcmClient(runtime);
    try {
      assert.equal(
        (
          await client.delete({
            id: "42",
            url: "x-local://wt_data/objects/0000/43.xml",
            permanent: true,
            ignoreMissing: true,
          })
        ).error?.code,
        "TARGET_MISMATCH",
      );
      assert.equal(
        (await client.delete({ id: "42", type: "bad type", permanent: true, ignoreMissing: true }))
          .error?.code,
        "INVALID_IDENTIFIER",
      );
      assert.equal(
        (
          await client.delete({
            id: "42",
            catalog: "bad cat",
            permanent: true,
            ignoreMissing: true,
          })
        ).error?.code,
        "INVALID_IDENTIFIER",
      );
      assert.equal(
        (await client.delete({ id: "42", permanent: true, ignoreMissing: "yes" as never })).error
          ?.code,
        "INVALID_ARGUMENT",
      );
      assert.equal(server.calls.length, 0);
      assert.deepEqual(
        unwrap(
          await client.delete({ id: "0x7ffffffffffffffe", permanent: true, ignoreMissing: true }),
        ),
        {
          missing: true,
          id: "0x7ffffffffffffffe",
          mutationOutcome: "not_sent",
        } satisfies MissingDeletedObjectData,
      );
      assert.deepEqual(
        unwrap(
          await client.delete({
            url: "x-local://wt_data/objects/0000/43.xml",
            permanent: true,
            ignoreMissing: true,
          }),
        ),
        {
          missing: true,
          url: "x-local://wt_data/objects/0000/43.xml",
          mutationOutcome: "not_sent",
        } satisfies MissingDeletedObjectData,
      );
    } finally {
      await client.close();
    }
  }

  // Сетевой сбой, SOAP 503, запрет записи, неверный catalog и отказ deleteDoc не подавляются.
  for (const [script, perms, input, code, outcome] of [
    [
      {
        "native.lds.loadDoc": () => {
          throw new WsHcmApiError("http", "ECONNREFUSED", {
            requestSent: false,
            details: { network: "refused" },
          });
        },
      },
      { write: true, execute: false },
      { id: "42", permanent: true, ignoreMissing: true },
      "PLATFORM_HTTP",
      "not_sent",
    ],
    [
      {
        "native.lds.loadDoc": () => {
          throw refusal("native.lds.loadDoc", 503);
        },
      },
      { write: true, execute: false },
      { id: "42", permanent: true, ignoreMissing: true },
      "PLATFORM_SOAP-FAULT",
      "not_sent",
    ],
    [
      {},
      { write: false, execute: false },
      { id: "42", permanent: true, ignoreMissing: true },
      "WRITE_DISABLED",
      "not_sent",
    ],
    [
      {
        "native.lds.loadDoc": { kind: "binary", bytes: Buffer.from("<group><id>42</id></group>") },
        "native.lds.xQuery": () => {
          throw refusal("native.lds.xQuery");
        },
      },
      { write: true, execute: false },
      { id: "42", permanent: true, catalog: "missing_catalog", ignoreMissing: true },
      "PLATFORM_SOAP-FAULT",
      "not_sent",
    ],
    [
      {
        "native.lds.loadDoc": { kind: "binary", bytes: Buffer.from("<group><id>42</id></group>") },
        "native.spxml2.getAppInfo": { default_db_name: "wt_data", databases: [] },
        "native.lds.deleteDoc": () => {
          throw refusal("native.lds.deleteDoc", 500);
        },
      },
      { write: true, execute: false },
      { id: "42", permanent: true, ignoreMissing: true },
      "PLATFORM_SOAP-FAULT",
      "indeterminate",
    ],
  ] as const) {
    const { runtime } = fakeRuntime(script as never, { permissions: perms });
    try {
      const res = await new HcmClient(runtime).delete(input as never);
      assert.equal(res.error?.code, code);
      assert.equal(res.error?.mutationOutcome, outcome);
    } finally {
      await runtime.close();
    }
  }

  // OpenSession HTTP 500 не маскируется под missing:true.
  await withHcmClient(
    {
      ...config,
      username: "u",
      password: "p",
      permissions: { write: true, execute: false },
      fetch: async (input) =>
        new URL(String(input)).pathname === "/loggedoff.html"
          ? new Response("")
          : new Response("<Fault><faultstring>login failed</faultstring></Fault>", {
              status: 500,
              headers: { "content-type": "application/soap+xml" },
            }),
    },
    async (client) => {
      assert.equal(
        (await client.delete({ id: "42", permanent: true, ignoreMissing: true })).error?.code,
        "PLATFORM_SOAP-FAULT",
      );
    },
  );
});

test("onCleanupError, toDecimalId/toHexId и ограничение окна logs.read при outputLimitBytes 32 МиБ", async () => {
  const f = fixture();
  f.runtime.close = async () => {
    throw new Error("private-close-detail");
  };
  const seen: unknown[] = [];
  const ok = await f.client.use(async () => ({ saved: true }), {
    onCleanupError(error, value) {
      assert.ok(error instanceof HcmCleanupError);
      assert.doesNotMatch(JSON.stringify(error), /private-close-detail/);
      seen.push(value);
    },
  });
  assert.deepEqual(ok, { saved: true });
  assert.deepEqual(seen, [{ saved: true }]);

  // При сбое action onCleanupError не вызывается; пробрасывается основная ошибка с getCleanupError.
  const primary = new HcmError("PRIMARY_FAILURE", "Ошибка.");
  let calls = 0;
  await assert.rejects(
    f.client.use(
      async () => {
        throw primary;
      },
      {
        onCleanupError() {
          calls++;
        },
      },
    ),
    (e: unknown) => e === primary && getCleanupError(e)?.code === "CLEANUP_FAILED",
  );
  assert.equal(calls, 0);

  // HTTP 401 при закрытии сессии шлюз пропускает сам.
  const version = await withHcmClient(
    {
      ...config,
      username: "u",
      password: "p",
      fetch: async (input, init) => {
        if (new URL(String(input)).pathname === "/loggedoff.html")
          return new Response("", { status: 401 });
        const m = /<soap:Body><([A-Za-z0-9]+)/.exec(String(init?.body ?? ""))?.[1] ?? "CallMethod";
        if (m === "CloseSession") return new Response("", { status: 401 });
        return new Response(
          soapEnvelope(
            m,
            m === "OpenSession"
              ? "<SessionID>7</SessionID>"
              : '<ResultData><Result VALUE-TYPE="string">2025.2</Result></ResultData>',
          ),
          { headers: { "content-type": "application/soap+xml", "set-cookie": "SessionID=7" } },
        );
      },
    },
    async (c) => unwrap(await c.status()).version,
    {
      onCleanupError() {
        calls++;
      },
    },
  );
  assert.equal(version, "2025.2");
  assert.equal(calls, 0);

  for (const [hex, dec] of [
    ["0x0000000000000000", "0"],
    ["0x000000000000002A", "42"],
    ["0x65D0B9F8F3D6EBB9", "7336568271880514489"],
    ["0xFFFFFFFFFFFFFFFF", "18446744073709551615"],
  ] as const) {
    assert.equal(toDecimalId(hex.toLowerCase()), dec);
    assert.equal(toHexId(dec), hex);
  }
  assert.equal(toHexId("0x2a"), "0x000000000000002A");
  assert.equal(toDecimalId("00042"), "42");
  for (const bad of [
    "",
    " 42",
    "-1",
    "0x",
    "0xZZ",
    "0x10000000000000000",
    "18446744073709551616",
    42 as never,
  ]) {
    assert.throws(() => toDecimalId(bad), { code: "INVALID_ARGUMENT" });
    assert.throws(() => toHexId(bad), { code: "INVALID_ARGUMENT" });
  }

  // logs.read без tailBytes при outputLimitBytes 32 МиБ ограничивает окно пределом maxResponseBytes.
  const maxResponseBytes = 32 * 1024 * 1024;
  const maxTail = maxLogTailBytes(maxResponseBytes);
  let requestedTail = 0;
  const { runtime } = fakeRuntime(
    {
      "native.rpc.call": (args) => {
        if (args.target === "tools_report.server_log_report")
          return { valueType: "string", lexicalValue: xhttpReportXml(maxTail + 1000) };
        requestedTail = Number((args.args as { lexicalValue: string }[])[1]!.lexicalValue);
        return {
          valueType: "string",
          lexicalValue: `Показано последние ${requestedTail} байт файла. Для просмотра всего файла его нужно сохранить.\n10:00:00 INFO ok\n`,
        };
      },
    },
    { maxResponseBytes, outputLimitBytes: 32 * 1024 * 1024 },
  );
  try {
    assert.equal((await new HcmClient(runtime).readLog({ file: "xhttp" })).ok, true);
    assert.equal(requestedTail, maxTail);
  } finally {
    await runtime.close();
  }
});
