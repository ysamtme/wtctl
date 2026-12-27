import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { HcmError } from "../src/errors.js";
import { HcmServer, withRequestSignal } from "../src/hcm-server.js";
import { WsHcmApiError } from "../src/protocol/error.js";
import { HttpTransport } from "../src/protocol/transport.js";
import { parseXml } from "../src/protocol/xml.js";
import { HcmRuntime } from "../src/runtime.js";
import { prepareScript } from "../src/scripts.js";
import { WriteOutcome } from "../src/write-outcome.js";
import { fakeServer, refuse, refusal, scratchRuntimeDir } from "./fake-server.js";

const notSent = new HcmError("X", "x", undefined, undefined, "not_sent");
const plain = new Error("x");
const unauthorized = () => new WsHcmApiError("http", "unauthorized", { status: 401 });
const atTheDoor = [new HcmError("RPC_SERVER_ONLY", "x"), new HcmError("UNKNOWN_RPC_TARGET", "x")];

function marked(): { outcome: WriteOutcome; withdraw: () => void } {
  const outcome = new WriteOutcome();
  return { outcome, withdraw: outcome.sending() };
}

test("без ошибки исхода нет, а отметка означает отправку только у операции, которая не чтение", () => {
  assert.deepEqual(new WriteOutcome().verdict("write"), { sent: false, ids: {}, exactIds: {} });
  for (const effect of ["write", "execute", "unknown"] as const) {
    const verdict = marked().outcome.verdict(effect);
    assert.equal(verdict.sent, true);
    assert.equal("mutationOutcome" in verdict, false);
  }
  assert.equal(marked().outcome.verdict("read").sent, false);
});

test("у чтения нет исхода, даже если его несёт собственная ошибка", () => {
  const { outcome } = marked();
  for (const error of [plain, new HcmError("X", "x"), notSent])
    assert.equal("mutationOutcome" in outcome.verdict("read", error), false);
});

test("неудавшаяся операция, которая не чтение, — not_sent без отметки, indeterminate с отметкой и снова not_sent, когда отметка снята", () => {
  for (const effect of ["write", "execute"] as const) {
    assert.equal(new WriteOutcome().verdict(effect, plain).mutationOutcome, "not_sent");
    const { outcome, withdraw } = marked();
    assert.equal(outcome.verdict(effect, plain).mutationOutcome, "indeterminate");
    withdraw();
    assert.equal(outcome.verdict(effect, plain).mutationOutcome, "not_sent");
  }
});

test("отклонение единственного запроса rpc.call — not_sent, хотя запрос был отмечен", () => {
  for (const error of atTheDoor) {
    const verdict = marked().outcome.verdict("write", error);
    assert.equal(verdict.sent, true);
    assert.equal(verdict.mutationOutcome, "not_sent");
  }
  const refused = new WsHcmApiError("soap-fault", "x", { status: 500 });
  assert.equal(marked().outcome.verdict("write", refused).mutationOutcome, "indeterminate");
});

test("отказ на входе, заставший отметку на месте, — indeterminate и говорит об этом", () => {
  const verdict = marked().outcome.verdict("write", unauthorized());
  assert.equal(verdict.mutationOutcome, "indeterminate");
  assert.equal(verdict.refusedAfterSend, true);
});

test("общий путь вызова снимает отметку с запроса, отклонённого на входе", async () => {
  const server = new HcmServer(
    fakeServer({ "native.lds.putDoc": refuse(401), "web.rpc.call": refuse(401) }),
  );
  const first = new WriteOutcome();
  await assert.rejects(server.call("native.lds.putDoc", put, first));
  assert.equal(first.verdict("write", unauthorized()).mutationOutcome, "not_sent");

  // Прежний запрос, который прошёл, сохраняет свою отметку.
  const later = new WriteOutcome();
  later.sending();
  await assert.rejects(server.call("native.lds.putDoc", put, later));
  assert.equal(later.verdict("write", unauthorized()).mutationOutcome, "indeterminate");

  const code = new WriteOutcome();
  await assert.rejects(server.runCode(prepareScript("RESULT = [];"), code));
  assert.equal(code.verdict("execute", unauthorized()).mutationOutcome, "not_sent");
});

test("подтверждённая запись сохраняет исход confirmed при последующей ошибке (например таймауте ожидания)", () => {
  const { outcome, withdraw } = marked();
  outcome.confirm();
  assert.equal(outcome.verdict("execute", plain).mutationOutcome, "confirmed");
  assert.equal(outcome.verdict("execute", unauthorized()).mutationOutcome, "confirmed");
  assert.equal(outcome.verdict("execute", unauthorized()).refusedAfterSend, undefined);
  withdraw();
  assert.equal(outcome.verdict("execute", plain).mutationOutcome, "not_sent");

  // Без отметки отправки confirm не делает не отправленную операцию confirmed.
  const empty = new WriteOutcome();
  empty.confirm();
  assert.equal(empty.verdict("write", plain).mutationOutcome, "not_sent");
});

test("снятие относится к своей отметке и срабатывает один раз", () => {
  const outcome = new WriteOutcome();
  const [first, second] = [outcome.sending(), outcome.sending()];
  first();
  first();
  assert.equal(outcome.verdict("write").sent, true);
  second();
  assert.equal(outcome.verdict("write").sent, false);
});

test("записанные ID заменяются более поздними значениями и никогда не стираются undefined", () => {
  const outcome = new WriteOutcome();
  outcome.note({ objectId: "1", url: "x-local://a" });
  outcome.note({ objectId: "2", url: undefined } as never);
  const { ids, exactIds } = outcome.verdict("write");
  assert.deepEqual(ids, { objectId: "2", url: "x-local://a" });
  assert.deepEqual(exactIds, { objectId: "2" });
});

test("точными считаются только корректно сформированные ID", () => {
  const hex32 = "0123456789abcdef0123456789abcdef";
  const cases: [string, string, boolean][] = [
    ["mutationId", "123e4567-e89b-42d3-a456-426614174000", true],
    ["mutationId", "123e4567-e89b-12d3-a456-426614174000", false],
    ["objectId", "41", true],
    ["objectId", "0x1000000000000029", true],
    ["objectId", "18446744073709551615", true],
    ["objectId", "18446744073709551616", false],
    ["objectId", "0x10000000000000000", false],
    ["objectId", "-1", false],
    ["executionId", `hcm_inline_${hex32}`, true],
    ["executionId", `hcm_inline_${hex32.slice(1)}`, false],
    ["executionId", "untrusted-inline", false],
  ];
  for (const [key, value, exact] of cases) {
    const outcome = new WriteOutcome();
    outcome.note({ [key]: value });
    assert.equal(Object.hasOwn(outcome.verdict("write").exactIds, key), exact, `${key} ${value}`);
  }
});

const put = { url: "x-local://wt_data/objects/0000/41.xml", data: "<fixture/>" };
const query = { query: "for $e in fixtures return $e" };
const load = { url: put.url };

test("запрос, способный изменить сервер, отклоняется без владельца до того, как дойдёт до сервера", async () => {
  const fake = fakeServer({ "*": { ok: true } });
  const server = new HcmServer(fake);
  await assert.rejects(server.call("native.lds.putDoc", put), /без владельца/);
  await assert.rejects(server.call("native.lds.xQuery", query), /без владельца/);
  assert.equal(fake.calls.length, 0);
  await server.call("native.lds.loadDoc", load);
  assert.equal(fake.calls.length, 1);
});

test("read пропускает запрос класса execute без отметки и всё равно отклоняет запись", async () => {
  const fake = fakeServer({ "*": { ok: true } });
  const server = new HcmServer(fake);
  await server.read("native.lds.xQuery", query);
  await assert.rejects(server.read("native.lds.putDoc", put), /без владельца/);
  assert.deepEqual(
    fake.calls.map((call) => call.id),
    ["native.lds.xQuery"],
  );
});

test("собственный вызов помечается; ошибка порта, доказывающая, что ничего не отправлено, снимает отметку, а отказ сервера — нет", async () => {
  const fake = fakeServer({ "native.lds.putDoc": { completed: true } });
  const server = new HcmServer(fake);
  const outcome = new WriteOutcome();
  await server.call("native.lds.putDoc", put, outcome);
  assert.equal(outcome.verdict("write").sent, true);

  const local = new WriteOutcome();
  fake.on("native.lds.putDoc", () => {
    throw new WsHcmApiError("protocol", "not sent", { requestSent: false });
  });
  await assert.rejects(server.call("native.lds.putDoc", put, local));
  assert.equal(local.verdict("write").sent, false);

  const refused = new WriteOutcome();
  fake.on("native.lds.putDoc", () => {
    throw refusal("native.lds.putDoc");
  });
  await assert.rejects(server.call("native.lds.putDoc", put, refused));
  assert.equal(refused.verdict("write").sent, true);
});

test("код, выполняемый на сервере, записывает свой ID исполнения, остаётся отмеченным после ответа и снимается в простое", async () => {
  const body =
    '<error VALUE-TYPE="integer">0</error><error_text VALUE-TYPE="string"/><ticks VALUE-TYPE="integer">1</ticks><result VALUE-TYPE="Array"/><columns VALUE-TYPE="Array"/><data VALUE-TYPE="Object"/><total VALUE-TYPE="integer">0</total>';
  const answer = parseXml(`<ResultData><Result VALUE-TYPE="Object">${body}</Result></ResultData>`);
  const server = new HcmServer(fakeServer({ "web.rpc.call": answer }));
  const script = prepareScript("RESULT = [];");

  const busy = new WriteOutcome();
  await server.runCode(script, busy, () => false);
  const verdict = busy.verdict("execute");
  assert.equal(verdict.sent, true);
  assert.equal(verdict.ids.executionId, script.executionId);

  const idle = new WriteOutcome();
  await server.runCode(script, idle, (data) => data.result.length === 0);
  assert.equal(idle.verdict("execute").sent, false);

  const bare = new WriteOutcome();
  await server.runCode(script, bare);
  assert.equal(bare.verdict("execute").sent, true);

  const unsent = new WriteOutcome();
  const broken = new HcmServer(
    fakeServer({
      "web.rpc.call": () => {
        throw new WsHcmApiError("protocol", "not sent", { requestSent: false });
      },
    }),
  );
  await assert.rejects(broken.runCode(script, unsent));
  assert.equal(unsent.verdict("execute").sent, false);
});

const soapXml = (method: string, inner: string) =>
  `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope/"><soap:Body><${method}Response>${inner}</${method}Response></soap:Body></soap:Envelope>`;
const okScriptBody =
  '<ResultData><Result VALUE-TYPE="Object"><error VALUE-TYPE="integer">0</error><error_text VALUE-TYPE="string"/><ticks VALUE-TYPE="integer">1</ticks><result VALUE-TYPE="Array"/><columns VALUE-TYPE="Array"/><data VALUE-TYPE="Object"/><total VALUE-TYPE="integer">0</total></Result></ResultData>';
const warmRuntime = (baseUrl: string, fetch?: typeof globalThis.fetch) =>
  new HcmRuntime({
    name: "warm-network",
    baseUrl,
    username: "user",
    password: "secret",
    timeoutMs: 2000,
    maxResponseBytes: 1024 * 1024,
    outputLimitBytes: 8192,
    runtimeDir: scratchRuntimeDir,
    permissions: { write: true, execute: true },
    ...(fetch ? { fetch } : {}),
  });

test("на открытой сессии отказ до соединения (ECONNREFUSED/DNS/certificate) и готовый AbortSignal дают not_sent, а после — indeterminate", async () => {
  // 1. Живой сокет: закрываем сервер между LoadDoc и PutDoc → ECONNREFUSED на открытой сессии даёт not_sent.
  let closeOnLoad = false;
  let closed: Promise<void> | undefined;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const p = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      if (p.endsWith("/main.htm"))
        return res
          .writeHead(200, { "set-cookie": "SessionID=w; Path=/" })
          .end('<script>gFaApp.webSessionToken="t";</script>');
      if (p.endsWith("/get_app_info"))
        return res
          .writeHead(200, { "content-type": "application/json" })
          .end('{"default_db_name":"wt_data","databases":[]}');
      if (p.endsWith("/get_form"))
        return res
          .writeHead(200, { "content-type": "application/xml" })
          .end(
            '<SPXML-FORM><sample><id TYPE="integer"/><name TYPE="string"/></sample></SPXML-FORM>',
          );
      const m = /<soap:Body><([A-Za-z0-9]+)/.exec(body)?.[1] ?? "Unknown";
      res.writeHead(200, {
        "content-type": "application/soap+xml",
        "set-cookie": "SessionID=live; Path=/",
        ...(m === "LoadDoc" && closeOnLoad ? { connection: "close" } : {}),
      });
      if (m === "OpenSession") res.end(soapXml(m, "<SessionID>42</SessionID>"));
      else if (m === "CallMethod") res.end(soapXml(m, okScriptBody));
      else if (m === "LoadDoc") {
        const xml = soapXml(m, "<Data><sample><id>41</id><name>A</name></sample></Data>");
        if (closeOnLoad)
          closed = new Promise((done) =>
            res.end(xml, () => {
              server.close(() => done());
              server.closeAllConnections();
            }),
          );
        else res.end(xml);
      } else res.end(soapXml(m, ""));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const live = warmRuntime(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  try {
    assert.equal((await live.call("execute.script", { code: "RESULT = [];" })).ok, true);
    assert.equal(
      (await live.call("objects.patch", { id: "41", patch: { name: "B" }, preview: true })).ok,
      true,
    );
    closeOnLoad = true;
    const patched = await live.call("objects.patch", { id: "41", patch: { name: "B" } });
    await closed;
    const scripted = await live.call("execute.script", { code: "RESULT = [];" });
    for (const failed of [patched, scripted]) {
      assert.equal(failed.error?.mutationOutcome, "not_sent");
      assert.match(failed.error?.hint ?? "", /Проверить, что сервер запущен/);
      assert.doesNotMatch(failed.error?.hint ?? "", /Запрос на запись ушёл/);
    }
  } finally {
    server.closeAllConnections();
    if (!closed) await new Promise<void>((r) => server.close(() => r()));
    await live.close().catch(() => undefined);
  }

  // 2. Классификация сетевых отказов до/после соединения и готового AbortSignal.
  const coded = (code: string) =>
    Object.assign(new TypeError("fetch failed"), {
      cause: Object.assign(new Error(code), { code }),
    });
  const preConnect: [string, Error, RegExp][] = [
    ["refused", coded("ECONNREFUSED"), /Проверить, что сервер запущен/],
    ["unknown_host", coded("ENOTFOUND"), /Проверить адрес и порт подключения/],
    ["unreachable", coded("EHOSTUNREACH"), /Проверить адрес и порт подключения/],
    ["certificate", coded("DEPTH_ZERO_SELF_SIGNED_CERT"), /NODE_EXTRA_CA_CERTS/],
  ];
  const afterConnect: [string, Error][] = [
    ["tls", coded("ERR_SSL_WRONG_VERSION_NUMBER")],
    ["timeout", coded("ETIMEDOUT")],
    ["reset", coded("ECONNRESET")],
    ["aborted", new DOMException("aborted", "AbortError")],
    ["failed", new TypeError("fetch failed")],
  ];
  for (const [net, err, sent] of [
    ...preConnect.map(([n, f]) => [n, f, false] as const),
    ...afterConnect.map(([n, f]) => [n, f, undefined] as const),
  ]) {
    const tr = new HttpTransport({
      baseUrl: "https://server.invalid/",
      timeoutMs: 1000,
      fetch: async () => {
        throw err;
      },
    });
    await assert.rejects(
      tr.send("/x"),
      (e: unknown) =>
        e instanceof WsHcmApiError && e.details?.network === net && e.requestSent === sent,
    );
  }
  let nextErr: Error | undefined;
  const rt = warmRuntime("https://server.invalid/", async (input, init) => {
    const body = typeof init?.body === "string" ? init.body : "";
    if (nextErr && body.includes("<CallMethod ")) throw nextErr;
    if (new URL(String(input)).pathname.endsWith("/main.htm"))
      return new Response('<script>gFaApp.webSessionToken="t";</script>', {
        headers: { "set-cookie": "SessionID=w; Path=/" },
      });
    const m = /<soap:Body><([A-Za-z0-9]+)/.exec(body)?.[1] ?? "CallMethod";
    return new Response(
      soapXml(m, m === "OpenSession" ? "<SessionID>42</SessionID>" : okScriptBody),
      {
        headers: { "content-type": "application/soap+xml", "set-cookie": "SessionID=o; Path=/" },
      },
    );
  });
  try {
    assert.equal((await rt.call("execute.script", { code: "RESULT = [];" })).ok, true);
    for (const [net, err, hint] of preConnect) {
      nextErr = err;
      const r = await rt.call("execute.script", { code: "RESULT = [];" });
      assert.equal(r.error?.mutationOutcome, "not_sent", net);
      assert.match(r.error?.hint ?? "", hint, net);
    }
    for (const [net, err] of afterConnect) {
      nextErr = err;
      const r = await rt.call("execute.script", { code: "RESULT = [];" });
      assert.equal(r.error?.mutationOutcome, "indeterminate", net);
      assert.match(r.error?.hint ?? "", /Запрос на запись ушёл/, net);
    }
    nextErr = undefined;
    const preAborted = await withRequestSignal(AbortSignal.abort(), () =>
      rt.call("execute.script", { code: "RESULT = [];" }),
    );
    assert.equal(preAborted.error?.mutationOutcome, "not_sent");
  } finally {
    nextErr = undefined;
    await rt.close().catch(() => undefined);
  }

  // 3. HTTP 500 при OpenSession обрывает пакетный objects.get и sql: в runtime.query без маскировки.
  let openCalls = 0;
  const loginFail = warmRuntime("http://127.0.0.1:9/", async (_i, init) => {
    if (typeof init?.body === "string" && init.body.includes("<OpenSession")) openCalls++;
    return new Response("Internal Server Error", { status: 500 });
  });
  try {
    const getRes = await loginFail.call("objects.get", { ids: ["1", "2", "3"], dbName: "wt_data" });
    assert.equal(getRes.error?.code, "PLATFORM_HTTP");
    assert.equal(openCalls, 1);
    const sqlRes = await loginFail.call("runtime.query", { query: "sql: SELECT 1" });
    assert.equal(sqlRes.error?.mutationOutcome, "not_sent");
    assert.doesNotMatch(sqlRes.error?.message ?? "", /SQL-запрос/);
  } finally {
    await loginFail.close().catch(() => undefined);
  }
});
