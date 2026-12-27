import assert from "node:assert/strict";
import { test } from "node:test";
import {
  NativeGateway,
  getNativeOperations,
  getEffectiveNativeEffect,
} from "../src/native/index.js";
import { WsHcmClient } from "../src/protocol/client.js";
import { HttpTransport } from "../src/protocol/transport.js";
import { prepare, validate } from "../src/native/validation.js";
import { HcmRuntime } from "../src/runtime.js";
import { rawXml, parseXml, escapeXml, buildXml } from "../src/protocol/xml.js";
import { parseSoapBody } from "../src/protocol/protocol.js";
import { WsHcmApiError } from "../src/protocol/error.js";
import { LogReader } from "../src/logs.js";
import { scratchRuntimeDir } from "./fake-server.js";

const base = {
  baseUrl: "http://fixture.invalid/hcm/",
  username: "fixture",
  password: "fixture",
  timeoutMs: 1000,
  maxResponseBytes: 1024 * 1024,
};

function soap(method: string, inner = ""): Response {
  return new Response(
    `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope/"><soap:Body><${method}Response>${inner}</${method}Response></soap:Body></soap:Envelope>`,
    {
      headers: {
        "content-type": "application/soap+xml",
        "set-cookie": "SessionID=synthetic; Path=/",
      },
    },
  );
}
function fixture() {
  const calls: Array<{
    url: URL;
    body: string;
    headers: Headers;
    method: string;
    fileBytes?: Uint8Array;
  }> = [];
  const fetch: typeof globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const body =
      typeof init.body === "string"
        ? init.body
        : init.body instanceof Uint8Array
          ? new TextDecoder().decode(init.body)
          : "";
    const uploaded = init.body instanceof FormData ? init.body.get("f") : null;
    const fileBytes =
      uploaded instanceof File ? new Uint8Array(await uploaded.arrayBuffer()) : undefined;
    calls.push({
      url,
      body,
      headers: new Headers(init.headers),
      method: init.method ?? "GET",
      ...(fileBytes ? { fileBytes } : {}),
    });
    assert.ok(url.pathname.startsWith("/hcm/"));
    const method = /<soap:Body><([A-Za-z0-9]+)/.exec(body)?.[1];
    if (method) {
      if (method === "OpenSession") return soap(method, "<SessionID>42</SessionID>");
      if (method === "GetNewObjectID") return soap(method, "<ObjectID>41</ObjectID>");
      if (method === "LoadDoc")
        return soap(method, "<Data><collaborator><id>41</id></collaborator></Data>");
      if (method === "CallMethod")
        return soap(
          method,
          '<ResultData><Result VALUE-TYPE="string">fixture</Result></ResultData>',
        );
      if (method === "CallMethodAsync") return soap(method, "<TrackingID>0x42</TrackingID>");
      return soap(method, "<Result>fixture</Result>");
    }
    if (url.pathname.endsWith("/main.htm"))
      return new Response('<script>gFaApp.webSessionToken="fixture-upload-token";</script>', {
        headers: { "set-cookie": "SessionID=web-fixture; Path=/" },
      });
    if (
      url.pathname.endsWith("/upload_file.htm") &&
      url.searchParams.get("action") === "upload_chunk"
    )
      return Response.json({
        error: 0,
        Url: `fixture-folder/${url.searchParams.get("file_name")}`,
      });
    if (
      url.pathname.endsWith("/upload_file.htm") &&
      url.searchParams.get("action") === "clear_chunks"
    )
      return new Response("\r\n");
    if (url.pathname.endsWith("/upload_file.htm"))
      return Response.json({
        Url: `fixture-folder/${uploaded instanceof File ? uploaded.name : "fixture"}`,
      });
    if (url.pathname.endsWith("/get_ui_text.htm"))
      return new Response("<collaborator><id>41</id></collaborator>");
    if (url.pathname.endsWith("/get_app_info")) return Response.json({ ok: true });
    return new Response("fixture");
  };
  return { fetch, calls };
}
function sample(schema: Record<string, unknown>, key = ""): unknown {
  if ("const" in schema) return schema.const;
  if (Array.isArray(schema.anyOf)) return sample(schema.anyOf[0] as Record<string, unknown>, key);
  if (schema.type === "object")
    return Object.fromEntries(
      Object.entries((schema.properties ?? {}) as Record<string, Record<string, unknown>>)
        .filter(([name]) => ((schema.required ?? []) as string[]).includes(name))
        .map(([name, child]) => [name, sample(child, name)]),
    );
  if (schema.type === "array") return [];
  if (schema.type === "number" || schema.type === "integer") return 1;
  if (schema.type === "boolean") return false;
  if (schema.type === "null") return null;
  if (schema["x-normalization"] === "xml") return "<fixture/>";
  if (key === "target") return "custom.unlisted";
  if (key === "document") return "<fixture/>";
  if (key === "documentXmlTemplate") return "<collaborator><id>{{objectId}}</id></collaborator>";
  if (/url/i.test(key)) return "x-local://wtv/fixture.xml";
  if (schema.pattern) return "42";
  return "fixture";
}
function operationSample(id: string, schema: Record<string, unknown>): Record<string, unknown> {
  const fileId = "00112233445566778899aabbccddeeff";
  if (id === "web.pages.uploadChunk")
    return {
      fileId,
      filename: "fixture.bin",
      index: 0,
      chunksTotal: 1,
      totalBytes: 1,
      offset: 0,
      data: { base64: "eA==" },
    };
  if (id === "web.pages.clearUploadChunks") return { fileId, chunksTotal: 1 };
  return sample(schema) as Record<string, unknown>;
}

test("удалённые низкоуровневые операции отклоняются в runtime с UNKNOWN_OPERATION и в шлюзе без обращения к сети", async () => {
  const mock = fixture();
  const runtime = new HcmRuntime({
    ...base,
    fetch: mock.fetch,
    name: "removed-ops",
    outputLimitBytes: 1024,
    runtimeDir: scratchRuntimeDir,
    permissions: { write: true, execute: true },
  });
  try {
    for (const id of [
      "web.lds.xQuery",
      "web.lds.releaseCursor",
      "web.lds.runMethod",
      "web.lds.deleteDoc",
      "web.spxml.callMethod",
      "web.spxml.getDoc",
      "web.spxml.putDoc",
      "web.spxml2.getAppInfo",
      "web.spxml2.getForm",
      "web.spxml2.getImage",
      "web.spxml2.getPreloadedDesignFiles",
      "web.spxml2.stdEncrypt",
      "web.resources.getImage",
      "web.resources.getCompoundResource",
      "web.pages.filePreviewPdf",
      "web.pages.getImage",
      "web.pages.getUrl",
      "web.lifecycle.admin",
      "web.lifecycle.main",
      "web.lifecycle.logout",
      "native.lds.getCatalogsStat",
      "native.lds.getModObjects",
      "native.lds.putUrl",
      "native.lds.releaseCursor",
      "native.lds.runMethod",
      "native.lds.idle",
      "web.experimental.authenticate",
      "anonymous.experimental.rawRequest",
      "native.experimental.rawRequest",
      "web.experimental.rawRequest",
    ]) {
      const result = await runtime.call(id, {});
      assert.equal(result.ok, false, id);
      assert.equal(result.error?.code, "UNKNOWN_OPERATION", id);
      await assert.rejects(runtime.gateway.call(id, {}), /Неизвестная низкоуровневая операция/);
    }
    // Внутренние операции шлюза тоже не видны снаружи и отклоняются runtime как UNKNOWN_OPERATION.
    for (const id of ["web.pages.getForm", "native.lds.loadUrl", "native.lds.deleteUrl"]) {
      const result = await runtime.call(id, {});
      assert.equal(result.ok, false, id);
      assert.equal(result.error?.code, "UNKNOWN_OPERATION", id);
    }
    assert.equal(mock.calls.length, 0);
  } finally {
    await runtime.close();
  }
});

test("двоичный результат несёт только kind, bytes и contentType и никогда — заголовки HTTP", async () => {
  const mock = fixture();
  const gateway = new NativeGateway({
    ...base,
    fetch: async (input, init) =>
      String(input).includes("/get_resource_image.html")
        ? new Response(Uint8Array.of(0, 255), { headers: { "x-private-fixture": "private" } })
        : mock.fetch(input, init),
  });
  const result = await gateway.call("native.resources.getImage", { resourceId: "42" });
  assert.deepEqual(Object.keys(result as object), ["kind", "bytes", "contentType"]);
  await gateway.close();
});

test("реестр операций имеет уникальные ID и исключает рефлексивный вызов закрытых методов", async () => {
  const operations = getNativeOperations();
  assert.equal(new Set(operations.map((item) => item.id)).size, operations.length);
  assert.equal(operations.find((item) => item.id === "native.lds.xQuery")?.effect, "execute");
  const mock = fixture();
  const gateway = new NativeGateway({ ...base, fetch: mock.fetch });
  await assert.rejects(
    gateway.call("native.lds.constructor", { $args: [] }),
    /Неизвестная низкоуровневая операция/,
  );
  assert.equal(mock.calls.length, 0);
  await gateway.close();
});

// Этот подставной сервер говорит только по HTTP/SOAP. У операций с сокетами свои,
// независимые подставные серверы на настоящем loopback: websocket-protocol.test.ts и websocket-frontends.test.ts.
for (const operation of getNativeOperations().filter((item) => item.group !== "websocket"))
  test(`подставные запрос и ответ: ${operation.id}`, async () => {
    const mock = fixture();
    const gateway = new NativeGateway({ ...base, fetch: mock.fetch });
    try {
      const result = await gateway.call(
        operation.id,
        operationSample(operation.id, operation.inputSchema),
      );
      assert.notEqual(result, undefined);
      if (operation.id.endsWith(".call"))
        assert.equal((result as { lexicalValue: string }).lexicalValue, "fixture");
    } finally {
      await gateway.close();
    }
  });

test("вызовы native делят одну сессию и всегда шлют KeepCursor=false; close запрещает дальнейшее обращение к сети", async () => {
  const mock = fixture();
  const gateway = new NativeGateway({ ...base, fetch: mock.fetch });
  await gateway.call("native.lds.xQuery", {
    query: "for $x in collaborators return $x",
  });
  await gateway.call("native.lds.xQuery", {
    query: "for $x in groups return $x",
    startPos: 1,
    maxCount: 1,
  });
  assert.equal(mock.calls.filter((call) => call.body.includes("<OpenSession ")).length, 1);
  const queries = mock.calls.filter((call) => call.body.includes("<XQuery "));
  assert.equal(queries.length, 2);
  for (const call of queries) {
    assert.ok(call.body.includes("<KeepCursor>false</KeepCursor>"));
    assert.ok(!call.body.includes("<CursorID>"));
  }
  await assert.rejects(
    gateway.call("native.lds.xQuery", { query: "1", keepCursor: true }),
    /такого аргумента у операции нет/,
  );
  await gateway.close();
  const count = mock.calls.length;
  await assert.rejects(gateway.call("native.spxml2.getAppInfo", {}), /закрыт/);
  assert.equal(mock.calls.length, count);
});

test("неверный XML, недостающие аргументы и неизвестные поля отклоняются без постоянных изменений", async () => {
  const mock = fixture();
  const gateway = new NativeGateway({ ...base, fetch: mock.fetch });
  await assert.rejects(gateway.call("native.lds.deleteDoc", {}), /обязательное значение не задано/);
  await assert.rejects(
    gateway.call("native.lds.deleteDoc", { url: "x-local://wtv/test.xml", extra: true }),
    /такого аргумента у операции нет/,
  );
  await assert.rejects(
    gateway.call("native.lds.putDoc", { url: "x-local://wtv/test.xml", data: "<!DOCTYPE a><a/>" }),
    /DOCTYPE/,
  );
  assert.ok(!mock.calls.some((call) => call.body.includes("<PutDoc ")));
  await gateway.close();
});

test("все потребители ответа ограничены по байтам и отменяют потоки сверх предела", async () => {
  let cancelled = false;
  const fetch: typeof globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(33));
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
  const transport = new HttpTransport({
    baseUrl: base.baseUrl,
    timeoutMs: 1000,
    maxResponseBytes: 32,
    fetch,
  });
  const response = await transport.send("/bounded");
  await assert.rejects(response.arrayBuffer(), /предел в байтах/);
  assert.equal(cancelled, true);
});

test("перенаправления сохраняют путь монтирования и cookie; внешние перенаправления и перенаправления записи отклоняются", async () => {
  const urls: string[] = [];
  const headers: Headers[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    urls.push(String(input));
    headers.push(new Headers(init?.headers));
    return urls.length === 1
      ? new Response(null, {
          status: 302,
          headers: { location: "/hcm/next", "set-cookie": "SessionID=redirect-fixture" },
        })
      : new Response("done");
  };
  const transport = new HttpTransport({ baseUrl: base.baseUrl, timeoutMs: 1000, fetch });
  assert.equal(await (await transport.send("/first")).text(), "done");
  assert.deepEqual(urls, ["http://fixture.invalid/hcm/first", "http://fixture.invalid/hcm/next"]);
  assert.equal(headers[1]!.get("cookie"), "SessionID=redirect-fixture");
  const external = new HttpTransport({
    baseUrl: base.baseUrl,
    timeoutMs: 1000,
    fetch: async () =>
      new Response(null, { status: 302, headers: { location: "https://outside.invalid/" } }),
  });
  await assert.rejects(external.send("/first"), /Перенаправление ведёт на другой сервер/);
  await assert.rejects(
    external.send("/first", { method: "POST", body: "fixture" }),
    /запроса на запись/,
  );
});

test("частичный bootstrap web выходит из сессии, а освобождённые сессии не принимают повторного использования", async () => {
  const mock = fixture();
  const fetch: typeof globalThis.fetch = async (input, init) =>
    typeof init?.body === "string" && init.body.includes("<OpenSession ")
      ? new Response("broken")
      : mock.fetch(input, init);
  const client = new WsHcmClient({
    ...base,
    auth: { username: "fixture", password: "fixture" },
    fetch,
  });
  await assert.rejects(client.openWebSession(), /Неверный XML|В ответе нет/);
  assert.ok(mock.calls.some((call) => call.url.pathname.endsWith("/logout.htm")));
  assert.ok(mock.calls.some((call) => call.url.pathname.endsWith("/logout2.htm")));
  const normal = new WsHcmClient({
    ...base,
    auth: { username: "fixture", password: "fixture" },
    fetch: mock.fetch,
  });
  const session = await normal.openNativeSession();
  await session.close();
  const count = mock.calls.length;
  await assert.rejects(session.spxml2.getAppInfo(), /закрыт/);
  assert.equal(mock.calls.length, count);
});

test("параллельные вызовы close ждут одной и той же очистки и дорабатывают принятые операции из очереди", async () => {
  const mock = fixture();
  const gateway = new NativeGateway({ ...base, fetch: mock.fetch });
  const accepted = gateway.call("native.lds.xQuery", { query: "for $e in groups return $e" });
  const first = gateway.close();
  const second = gateway.close();
  assert.equal(first, second);
  await accepted;
  await first;
  assert.equal(mock.calls.filter((call) => call.body.includes("<OpenSession ")).length, 1);
  assert.equal(mock.calls.filter((call) => call.body.includes("<CloseSession ")).length, 1);
});

test("вызовы native в очереди запоминают повторно используемые URL и вложенные двоичные и XML-обёртки в момент приёма", async () => {
  const mock = fixture();
  const gateway = new NativeGateway({ ...base, fetch: mock.fetch });
  const doc = { url: "x-local://wt_data/original-a.xml", data: { xml: "<doc>A</doc>" } };
  const first = gateway.call("native.lds.putDoc", doc);
  doc.url = "x-local://wt_data/original-b.xml";
  doc.data.xml = "<doc>B</doc>";
  const second = gateway.call("native.lds.putDoc", doc);
  doc.url = "x-local://wt_data/unaccepted-c.xml";
  doc.data.xml = "<doc>C</doc>";
  const upload = { filename: "original.bin", data: { base64: "QQ==" } };
  const uploaded = gateway.call("web.pages.uploadFile", upload);
  upload.filename = "unaccepted.bin";
  upload.data.base64 = "Qw==";
  const rpc = {
    target: "custom.original",
    args: [
      { valueType: "object", lexicalValue: { xml: '<Item VALUE-TYPE="string">original</Item>' } },
    ],
  };
  const third = gateway.call("native.rpc.call", rpc);
  rpc.target = "custom.unaccepted";
  rpc.args[0]!.lexicalValue.xml = '<Item VALUE-TYPE="string">unaccepted</Item>';
  await Promise.all([first, second, uploaded, third]);
  const writes = mock.calls.filter((call) => call.body.includes("<PutDoc "));
  assert.equal(writes.length, 2);
  assert.ok(writes[0]!.body.includes("<Url>x-local://wt_data/original-a.xml</Url>"));
  assert.ok(writes[0]!.body.includes("\r\n\r\n<doc>A</doc>\r\n--"));
  assert.ok(writes[1]!.body.includes("<Url>x-local://wt_data/original-b.xml</Url>"));
  assert.ok(writes[1]!.body.includes("\r\n\r\n<doc>B</doc>\r\n--"));
  assert.deepEqual(await uploaded, { Url: "fixture-folder/original.bin" });
  const uploadRequest = mock.calls.find((request) =>
    request.url.pathname.endsWith("/upload_file.htm"),
  )!;
  assert.deepEqual(uploadRequest.fileBytes, Uint8Array.of(0x41));
  const call = mock.calls.find((request) => request.body.includes("<CallMethod "))!;
  assert.ok(call.body.includes("<MethodName>original</MethodName>"));
  assert.ok(call.body.includes(">original</Item>"));
  assert.ok(!call.body.includes("unaccepted"));
  await gateway.close();
});

test("web.session.close выполняет CloseSession, logout и logout2, сбрасывает токен старой сессии и после сбоя выхода открывает новую", async () => {
  const mock = fixture();
  let failLogout = false;
  const gateway = new NativeGateway({
    ...base,
    fetch: async (input, init) => {
      if (failLogout && new URL(String(input)).pathname.endsWith("/logout.htm")) {
        mock.calls.push({
          url: new URL(String(input)),
          body: "",
          headers: new Headers(init?.headers),
          method: init?.method ?? "GET",
        });
        return new Response("failed logout", { status: 500 });
      }
      return mock.fetch(input, init);
    },
  });
  try {
    const first = await gateway.web();
    const beforeClose = mock.calls.length;
    assert.deepEqual(await gateway.call("web.session.close", {}), { closed: true, profile: "web" });
    const firstCloseSequence = mock.calls
      .slice(beforeClose)
      .map((call) =>
        call.body.includes("<CloseSession ") ? "CloseSession" : call.url.pathname.split("/").at(-1),
      );
    assert.deepEqual(firstCloseSequence, ["CloseSession", "logout.htm", "logout2.htm"]);
    await assert.rejects(
      first.pages.uploadFile({ filename: "a.bin", data: Uint8Array.of(1) }),
      /закрыт|токен/i,
    );

    await gateway.call("web.pages.uploadFile", { filename: "next.bin", data: { base64: "QQ==" } });
    assert.equal(mock.calls.filter((call) => call.url.pathname.endsWith("/main.htm")).length, 2);

    const second = await gateway.web();
    failLogout = true;
    const beforeFailedClose = mock.calls.length;
    await assert.rejects(
      gateway.call("web.session.close", {}),
      (error) => error instanceof WsHcmApiError && error.kind === "cleanup",
    );
    const failedCloseSequence = mock.calls
      .slice(beforeFailedClose)
      .map((call) =>
        call.body.includes("<CloseSession ") ? "CloseSession" : call.url.pathname.split("/").at(-1),
      );
    assert.deepEqual(failedCloseSequence, ["CloseSession", "logout.htm", "logout2.htm"]);
    await assert.rejects(
      second.pages.uploadFile({ filename: "b.bin", data: Uint8Array.of(2) }),
      /закрыт|токен/i,
    );

    failLogout = false;
    await gateway.call("web.pages.uploadFile", {
      filename: "recovered.bin",
      data: { base64: "QQ==" },
    });
    assert.equal(mock.calls.filter((call) => call.url.pathname.endsWith("/main.htm")).length, 3);
  } finally {
    await gateway.close().catch(() => undefined);
  }
});

test("реестр native описывает чтение конечного результата асинхронных операций на 1171", () => {
  const description = getNativeOperations().find(
    (operation) => operation.id === "web.spxml.getAsyncMethodStatus",
  )!.description;
  assert.match(description, /1171/);
  assert.match(description, /первый ответ о завершении расходует/);
  assert.match(description, /ответ HTTP потерян/);
});

test("динамический RPC сохраняет аргументы XML в явной обёртке, не навязывая список разрешённых целей", async () => {
  const mock = fixture();
  const gateway = new NativeGateway({ ...base, fetch: mock.fetch });
  await gateway.call("native.rpc.call", {
    target: "custom.unlisted",
    args: [{ valueType: "object", lexicalValue: { xml: '<Item VALUE-TYPE="string">safe</Item>' } }],
  });
  const call = mock.calls.find((request) => request.body.includes("<CallMethod "));
  assert.ok(call?.body.includes('<Item VALUE-TYPE="string">safe</Item>'));
  assert.ok(!call?.body.includes("&lt;Item"));
  await gateway.close();
});

test("упавший ограниченный поток освобождает исходный reader ответа", async () => {
  const original = new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("synthetic broken stream"));
      },
    }),
  );
  const transport = new HttpTransport({
    baseUrl: base.baseUrl,
    timeoutMs: 1000,
    maxResponseBytes: 32,
    fetch: async () => original,
  });
  const response = await transport.send("/read");
  await assert.rejects(
    response.arrayBuffer(),
    (error) =>
      error instanceof Error &&
      (error as { kind?: string }).kind === "http" &&
      error.message === "Не удалось прочитать тело HTTP-ответа",
  );
  assert.equal(original.body?.locked, false);
});

test("неверная запись цели динамического RPC отклоняется ещё до открытия сессии", async () => {
  const mock = fixture();
  const gateway = new NativeGateway({ ...base, fetch: mock.fetch });
  await assert.rejects(
    gateway.call("native.rpc.call", { target: "library.method.extra", args: [] }),
    /значение записано неверно/,
  );
  assert.equal(mock.calls.length, 0);
  await gateway.close();
});

test("границы схемы и значения enum проверяются, в том числе длина строки в Unicode", () => {
  const rejected: Array<[unknown, Record<string, unknown>]> = [
    ["1", { type: "integer" }],
    [1.5, { type: "integer" }],
    [-1, { type: "integer", minimum: 0 }],
    [11, { type: "number", maximum: 10 }],
    [NaN, { type: "number" }],
    [Infinity, { type: "integer" }],
    ["", { type: "string", minLength: 1 }],
    ["ab", { type: "string", maxLength: 1 }],
    [[], { type: "array", minItems: 1 }],
    [[1, 2], { type: "array", maxItems: 1 }],
    ["wrong", { type: "string", enum: ["right"] }],
  ];
  for (const [value, schema] of rejected) assert.throws(() => validate(value, schema), TypeError);
  validate("😀", { type: "string", minLength: 1, maxLength: 1 });
  validate({ a: [1] }, { enum: [{ a: [1] }] });
  validate(0, { type: "integer", minimum: 0, maximum: 0 });
  const objectSchema = {
    type: "object",
    properties: { url: { type: "string" } },
    required: ["url"],
    additionalProperties: false,
  };
  assert.throws(
    () => validate(Object.create({ url: "inherited" }), objectSchema),
    /обязательное значение не задано/,
  );
  for (const key of ["__proto__", "constructor", "toString"])
    assert.throws(
      () => validate(JSON.parse(`{"url":"fixture","${key}":"unexpected"}`), objectSchema),
      /такого аргумента у операции нет/,
    );
});

test("validate и prepare пропускают известные необязательные поля с undefined и отклоняют обязательные и неизвестные", () => {
  const schema = {
    type: "object",
    properties: {
      url: { type: "string" },
      tryLock: { type: "boolean" },
      items: { type: "array", items: { type: "string" } },
    },
    required: ["url"],
    additionalProperties: false,
  };
  const prepared = prepare(
    { url: "x-local://wtv/a.xml", tryLock: undefined, items: undefined },
    schema,
  );
  assert.deepEqual(prepared, { url: "x-local://wtv/a.xml" });
  assert.equal(Object.hasOwn(prepared, "tryLock"), false);
  assert.equal(Object.hasOwn(prepared, "items"), false);
  assert.throws(() => validate({ url: undefined }, schema), /обязательное значение не задано/);
  assert.throws(
    () => validate({ url: "x-local://wtv/a.xml", extra: undefined }, schema),
    /такого аргумента у операции нет/,
  );
});

test("составные целые и пределы пакета отказывают до открытия контекста native", async () => {
  const mock = fixture();
  const runtime = new HcmRuntime({
    ...base,
    fetch: mock.fetch,
    name: "synthetic-validation",
    outputLimitBytes: 1024,
    runtimeDir: scratchRuntimeDir,
    permissions: { write: true, execute: true },
  });
  for (const [id, args] of [
    ["runtime.query", { catalog: "presence_states", startPosition: 1.5 }],
    ["runtime.query", { catalog: "presence_states", startPosition: -1 }],
    ["runtime.batch", { steps: [] }],
    ["runtime.batch", { steps: Array.from({ length: 101 }, () => ({ id: "runtime.status" })) }],
  ] as const) {
    const result = await runtime.call(id, args);
    assert.equal(result.ok, false);
    assert.equal(result.error?.mutationOutcome, "not_sent");
  }
  assert.equal(mock.calls.length, 0);
  await runtime.close();
});

test("отказ по аргументу с именем password не маскируется, а длина сообщения ограничена", async () => {
  const mock = fixture();
  const runtime = new HcmRuntime({
    ...base,
    fetch: mock.fetch,
    name: "synthetic-validation",
    outputLimitBytes: 1024,
    runtimeDir: scratchRuntimeDir,
    permissions: { write: true, execute: true },
  });
  const result = await runtime.call("runtime.status", { password: 1 });
  assert.equal(result.error?.code, "INVALID_ARGUMENT");
  assert.match(result.error?.message ?? "", /password: такого аргумента у операции нет\./);
  // Имя неизвестного аргумента задаёт вызывающий: сообщение всё равно короткое.
  const long = await runtime.call("runtime.status", { ["x".repeat(10_000)]: 1 });
  assert.equal(long.error?.code, "INVALID_ARGUMENT");
  assert.ok((long.error?.message.length ?? 0) <= 500);
  await runtime.close();
});

test("отказ по аргументу, который шлюз находит до отправки, у записи и выполнения кода — not_sent", async () => {
  const mock = fixture();
  const runtime = new HcmRuntime({
    ...base,
    fetch: mock.fetch,
    name: "synthetic-validation",
    outputLimitBytes: 1024,
    runtimeDir: scratchRuntimeDir,
    permissions: { write: true, execute: true },
  });
  // Сессии native и web открываются заранее: дальше ни один запрос не должен уйти.
  assert.equal((await runtime.call("native.lds.loadDoc", { url: "x-local://a.xml" })).ok, true);
  assert.equal((await runtime.call("web.pages.getUiText", {})).ok, true);
  const opened = mock.calls.length;
  for (const [id, args] of [
    ["native.lds.deleteDoc", { url: "x-local://wt_data/a\u0001.xml" }],
    ["native.lds.xQuery", { query: "for $e in x\u0001 return $e" }],
    ["web.pages.uploadFile", { filename: "../bad.txt", data: "x" }],
    [
      "native.physicalDocuments.createFromXml",
      { documentXmlTemplate: "<x><id>{{objectId}}</id></x>", dbName: "wt data" },
    ],
  ] as const) {
    const { error } = await runtime.call(id, args);
    assert.deepEqual([error?.code, error?.mutationOutcome], ["INVALID_ARGUMENT", "not_sent"], id);
  }
  assert.equal(mock.calls.length, opened);
  await runtime.close();
});

test("литералы и ссылки XML отклоняют символы, недопустимые в XML 1.0, до транспорта", async () => {
  for (const source of [
    "<a>\u0000</a>",
    "<a>\ud800</a>",
    "<a>\udfff</a>",
    "<a>&#0;</a>",
    "<a>&#xD800;</a>",
    "<a>&#x110000;</a>",
  ]) {
    assert.throws(() => rawXml(source), /недопустимый символ/);
    assert.throws(() => parseXml(source), /недопустимый символ/);
  }
  assert.throws(() => escapeXml("\u0001"), /недопустимый символ/);
  for (const source of [
    "<a>😀\t\n\r</a>",
    "<a><![CDATA[&#0;]]></a>",
    "<a><!--&#xD800;--></a>",
    "<a><?test &#0;?></a>",
  ])
    assert.doesNotThrow(() => rawXml(source));
  const mock = fixture();
  const gateway = new NativeGateway({ ...base, fetch: mock.fetch });
  await assert.rejects(
    gateway.call("native.lds.putDoc", { url: "x-local://fixture.xml", data: "<a>&#0;</a>" }),
    /недопустимый символ/,
  );
  assert.equal(mock.calls.length, 0);
  await gateway.close();
});

test("присутствующие пустые узлы ответа SOAP принимаются, а отсутствующие всё равно дают отказ", () => {
  for (const method of ["PutDoc", "DeleteUrl", "CloseSession"]) {
    for (const node of [`<${method}Response/>`, `<${method}Response></${method}Response>`])
      assert.deepEqual(
        parseSoapBody(
          method,
          `<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope/"><s:Body>${node}</s:Body></s:Envelope>`,
          200,
        ),
        {},
      );
    assert.throws(
      () =>
        parseSoapBody(
          method,
          '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope/"><s:Body/></s:Envelope>',
          200,
        ),
      /В ответе нет/,
    );
  }
});

test("SOAP Fault закрывает значения заголовков авторизации и cookie до конца строки", () => {
  assert.throws(
    () =>
      parseSoapBody(
        "CallMethod",
        '<Fault><faultstring>Отказ.\nAuthorization: Bearer tok456\nCookie: a=1; sid=sid789\npassword="first\nsecond" SessionID=\nsid654 Выход</faultstring></Fault>',
        500,
      ),
    (error: unknown) => {
      assert.ok(error instanceof WsHcmApiError);
      assert.equal(
        error.message,
        "Отказ. Authorization: [redacted] Cookie: [redacted] password=[redacted] SessionID= [redacted] Выход",
      );
      return true;
    },
  );
});

test("символьные ссылки XML раскрываются ровно один раз в тексте и атрибутах, без сущностей HTML", () => {
  assert.deepEqual(parseXml('<x a="&#13;&#xD;&#9;&#x1F600;">&#13;&#xD;&#10;&#00000000065;</x>'), {
    x: { "#text": "\r\r\nA", "@_a": "\r\r\t😀" },
  });
  for (const [source, expected] of [
    ["&amp;#10;", "&#10;"],
    ["&#38;#xA;", "&#xA;"],
    ["&#x26;#10;", "&#10;"],
    ["&#0000038;#10;", "&#10;"],
    ["&amp;lt;", "&lt;"],
  ])
    assert.equal(parseXml(`<x>${source}</x>`).x, expected);
  assert.equal(parseXml("<x>&#10;<![CDATA[&#10;&nbsp;]]>&#13;</x>").x, "\n&#10;&nbsp;\r");
  assert.equal(parseXml("<x><!-- &#10;&nbsp; -->A&#10;</x>").x, "A\n");
  assert.throws(() => parseXml("<x>&nbsp;</x>"), /нет среди допустимых/);
  assert.throws(() => parseXml('<x a="&#xD800;"/>'), /недопустимый символ/);
  assert.throws(() => parseXml("<x>&raw</x>"), /одиночный знак &/);
  assert.equal(
    parseXml("<x><![CDATA[<!DOCTYPE html><html>&nbsp;</html>]]></x>").x,
    "<!DOCTYPE html><html>&nbsp;</html>",
  );
  assert.deepEqual(parseXml(buildXml({ x: { "@_a": "\r😀", "#text": "\r\n&literal" } })), {
    x: { "#text": "\r\n&literal", "@_a": "\r😀" },
  });
});

test("неразрешённые ссылки пакета требуют права на запись для условных операций блокировки", () => {
  const lockable = getNativeOperations().filter((operation) => operation.method === "loadDoc");
  assert.equal(lockable.length, 1);
  for (const operation of lockable) {
    assert.equal(getEffectiveNativeEffect(operation, { tryLock: true }), "write", operation.id);
    assert.equal(
      getEffectiveNativeEffect(operation, { tryLock: { $ref: "policy.data.lock" } }),
      "write",
      operation.id,
    );
    assert.equal(
      getEffectiveNativeEffect(operation, { $ref: "metadata.data.arguments" }),
      "write",
      operation.id,
    );
    assert.equal(
      getEffectiveNativeEffect(operation, { tryLock: false }),
      operation.effect,
      operation.id,
    );
    assert.equal(
      getEffectiveNativeEffect(operation, { tryLock: { $ref: "policy.data.lock", extra: false } }),
      operation.effect,
      operation.id,
    );
  }
});

test("логи нулевого размера проходят через декодер XML native RPC как пустые текст и события", async () => {
  const mock = fixture();
  const gateway = new NativeGateway({
    ...base,
    fetch: async (input, init) => {
      if (String(input).endsWith("/api/spxml/CallMethod")) {
        const body =
          typeof init?.body === "string"
            ? init.body
            : new TextDecoder().decode(init?.body as Uint8Array);
        const report =
          "<data><rs><r><cs><c><t>Fixture</t></c><c/><c><t>empty.log</t></c><c><t>0</t></c><c><t>xhttp</t></c><c/><c><t>x-local://Logs/empty.log</t></c></cs></r></rs></data>";
        return soap(
          "CallMethod",
          body.includes("<MethodName>server_log_report</MethodName>")
            ? `<ResultData><Result VALUE-TYPE="string">${escapeXml(report)}</Result></ResultData>`
            : body.includes('<arg-1 VALUE-TYPE="integer">0</arg-1>')
              ? `<ResultData><Result VALUE-TYPE="string">${escapeXml("Показано последние 0 байт файла. Для просмотра всего файла его нужно сохранить.\n")}</Result></ResultData>`
              : '<ResultData><Result VALUE-TYPE="string"/></ResultData>',
        );
      }
      return mock.fetch(input, init);
    },
  });
  try {
    const directEmpty = await gateway.call("native.rpc.call", {
      target: "tools.load_url_data_server",
      args: [
        { valueType: "string", lexicalValue: "x-local://Logs/empty.log" },
        { valueType: "null", lexicalValue: "" },
      ],
    });
    const typedEmpty = directEmpty as { valueType: string; lexicalValue: string };
    assert.equal(typedEmpty.valueType, "string");
    assert.equal(typedEmpty.lexicalValue, "");
    const reader = new LogReader(gateway, { maxResponseBytes: 1024 * 1024 });
    const read = await reader.read({ file: "empty.log", full: true });
    assert.equal(read.text, "");
    assert.equal(read.returnedChars, 0);
    const search = await reader.search({ file: "empty.log", full: true });
    assert.deepEqual(search.events, []);
    assert.equal(search.totalEvents, 0);
  } finally {
    await gateway.close();
  }
});

test("поля-счётчики native и поля загрузки отклоняют неверный ввод до любого транспорта", async () => {
  const mock = fixture();
  const gateway = new NativeGateway({ ...base, fetch: mock.fetch });
  for (const field of ["startPos", "maxCount"])
    for (const value of [
      0.5,
      Number.MAX_SAFE_INTEGER + 1,
      Number.MIN_SAFE_INTEGER - 1,
      NaN,
      Infinity,
    ])
      await assert.rejects(
        gateway.call("native.lds.xQuery", { query: "presence_states", [field]: value }),
        /нужно целое число|число больше допустимого|число меньше допустимого|нужно число/,
      );
  for (const filename of [
    "",
    "../fixture",
    "..fixture",
    "fixture..",
    ".",
    "a/b",
    "a\\b",
    "a\u0000b",
    "x".repeat(256),
  ])
    await assert.rejects(
      gateway.call("web.pages.uploadFile", { filename, data: "fixture" }),
      /строка короче допустимого|строка длиннее допустимого|значение записано неверно/,
    );
  for (const contentType of ["", "bad\nvalue", "x".repeat(257)])
    await assert.rejects(
      gateway.call("web.pages.uploadFile", {
        filename: "fixture.txt",
        data: "fixture",
        contentType,
      }),
      /строка короче допустимого|строка длиннее допустимого|значение записано неверно/,
    );
  assert.equal(mock.calls.length, 0);
  await gateway.close();
});
