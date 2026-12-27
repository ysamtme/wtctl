import assert from "node:assert/strict";
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseArguments } from "../src/cli/arguments.js";
import { commandInvocation } from "../src/cli/commands.js";
import { createStyler, stripAnsi } from "../src/cli/format/ansi.js";
import { extractTable, formatHumanError, renderHuman, renderRaw } from "../src/cli/format/human.js";
import { assertFormatSupported } from "../src/cli/format/index.js";
import { runCli } from "../src/cli/run.js";
import type { CliIo } from "../src/cli/types.js";
import {
  HcmClient,
  unwrap,
  type BatchDeletedObjectsData,
  type CreatePreviewData,
} from "../src/index.js";
import { HcmMcpTools } from "../src/mcp/server.js";
import { WsHcmApiError } from "../src/protocol/error.js";
import { parsePhysicalDocumentId } from "../src/protocol/physical-documents.js";
import { HcmRuntime } from "../src/runtime.js";
import { fakeRuntime, refusal, scratchRuntimeDir, type Script } from "./fake-server.js";
import { mcpJson } from "./mcp-json.js";

const FORM_XML =
  '<SPXML-FORM><group><id TYPE="integer"/><name TYPE="string"/><comment TYPE="string"/><created_at TYPE="date"/><full_label TYPE="string" PROPERTY="1"/><position_id TYPE="integer"/><position_name TYPE="string"/></group><OnBeforeSave EXPR="TopElem.position_name.Clear(); TopElem.position_name = &apos;x&apos;;"/></SPXML-FORM>';
const APP_INFO = {
  default_db_name: "wt_data",
  databases: [{ id: "wt_data", catalogs: [{ id: "groups", object_type: "group" }] }],
};
const binXml = (xml: string) => ({
  kind: "binary",
  bytes: new TextEncoder().encode(xml),
  contentType: "text/xml",
});
const docKey = (url: unknown) => {
  const id = parsePhysicalDocumentId(String(url));
  return id === undefined ? String(url) : BigInt(id).toString(10);
};
const groupScript = (docs: Map<string, string>, extra: Script = {}): Script => ({
  "native.spxml2.getAppInfo": APP_INFO,
  "native.spxml2.getForm": FORM_XML,
  "native.lds.loadDoc": (args) => {
    const xml = docs.get(docKey(args.url));
    if (!xml) throw refusal("native.lds.loadDoc", 500);
    return binXml(xml);
  },
  "native.lds.xQuery": (args) => {
    const id = /\$elem\/id\s*=\s*(\d+)/.exec(String(args.query))?.[1];
    return id && docs.has(id) ? { Data: { group: { id } } } : { Data: {} };
  },
  "native.lds.deleteDoc": (args) => {
    docs.delete(docKey(args.url));
    return { DeleteDocResult: "true" };
  },
  "native.lds.putDoc": (args) => {
    docs.set(docKey(args.url), String(args.data));
    return { PutDocResult: "true" };
  },
  ...extra,
});
const stubIo = (overrides: Partial<CliIo> = {}) => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const io: CliIo = {
    writeOut: async (t) => void stdout.push(t),
    writeError: async (t) => void stderr.push(t),
    readFile: async () => "",
    writeFile: async () => {},
    readStdin: async () => "",
    ...overrides,
  };
  return { io, stdout, stderr };
};

test("objects.delete({ ids }): пакетное удаление, частичные ошибки и DELETE_PARTIAL_FAILED при обрыве", async () => {
  const docs = new Map([
    ["1", "<group><id>1</id><name>A</name></group>"],
    ["2", "<group><id>2</id><name>B</name></group>"],
    ["3", "<other><id>3</id><name>C</name></other>"],
  ]);
  const { runtime, server } = fakeRuntime(groupScript(docs));
  try {
    assert.equal(
      runtime.getOperationEffect("objects.delete", { ids: ["1"], permanent: true }),
      "write",
    );
    for (const [args, code] of [
      [{ ids: ["1"], permanent: false }, "DELETE_MODE_REQUIRED"],
      [{ ids: ["1"], id: "1", permanent: true }, "INVALID_ARGUMENT"],
      [{ ids: [], permanent: true }, "INVALID_ARGUMENT"],
      [{ ids: ["1"], type: "bad type", permanent: true }, "INVALID_IDENTIFIER"],
      [{ ids: ["1"], dbName: "bad/db", permanent: true }, "INVALID_ARGUMENT"],
      [{ ids: ["1"], catalog: "bad cat", permanent: true }, "INVALID_IDENTIFIER"],
    ] as const) {
      const failed = await runtime.call("objects.delete", args as Record<string, unknown>);
      assert.equal(failed.error?.code, code);
      assert.equal(failed.error?.mutationOutcome, "not_sent");
    }
    assert.equal(server.calls.length, 0);

    const data = unwrap(
      await new HcmClient(runtime).delete({
        ids: ["1", "99", "3", "2"],
        type: "group",
        permanent: true,
      }),
    ) as BatchDeletedObjectsData;
    assert.equal(data.total, 4);
    assert.equal(data.deleted, 2);
    assert.equal(data.failed, 2);
    assert.ok(data.hint);
    assert.equal((data.items[1] as { error: { code: string } }).error.code, "PLATFORM_SOAP-FAULT");
    assert.equal((data.items[2] as { error: { code: string } }).error.code, "TYPE_MISMATCH");
    assert.equal(docs.has("1") || docs.has("2"), false);
    assert.equal(docs.has("3"), true);
    assert.equal(
      (
        await new HcmClient(runtime).delete({
          ids: ["3"],
          permanent: true,
          ignoreMissing: true,
        } as never)
      ).error?.code,
      "INVALID_ARGUMENT",
    );
  } finally {
    await runtime.close();
  }

  // Обрыв после 15 удалений хранит все 15 ID (>12) в details.deletedIds с indeterminate; сбой deleteDoc 500 и READ_BACK_MISMATCH прерывают пакет.
  const manyDocs = new Map(
    Array.from({ length: 16 }, (_, i) => [String(i + 1), `<group><id>${i + 1}</id></group>`]),
  );
  const ids = [...manyDocs.keys()];
  let loads = 0;
  const partial = fakeRuntime(
    groupScript(manyDocs, {
      "native.lds.loadDoc": (args) => {
        if (++loads === 16) throw new WsHcmApiError("http", "503", { status: 503 });
        return binXml(manyDocs.get(docKey(args.url))!);
      },
    }),
  );
  try {
    const res = await partial.runtime.call("objects.delete", { ids, permanent: true });
    assert.equal(res.error?.code, "DELETE_PARTIAL_FAILED");
    assert.equal(res.error?.mutationOutcome, "indeterminate");
    assert.deepEqual(res.error?.details?.deletedIds, ids.slice(0, 15));
    assert.equal(res.error?.details?.failedId, "16");
    assert.equal(res.error?.details?.status, 503);
  } finally {
    await partial.runtime.close();
  }

  for (const mode of ["delete500", "readback"] as const) {
    const d = new Map([
      ["1", "<group><id>1</id></group>"],
      ["2", "<group><id>2</id></group>"],
    ]);
    const base = groupScript(d);
    const { runtime: r } = fakeRuntime({
      ...base,
      "native.lds.deleteDoc": (args) => {
        const id = parsePhysicalDocumentId(String(args.url))!;
        if (id === "2" && mode === "delete500") throw refusal("native.lds.deleteDoc", 500);
        if (id === "2" && mode === "readback") return {};
        return (base["native.lds.deleteDoc"] as (a: Record<string, unknown>) => unknown)(args);
      },
    });
    try {
      const res = await r.call("objects.delete", { ids: ["1", "2"], permanent: true });
      assert.equal(res.error?.code, "DELETE_PARTIAL_FAILED", mode);
      assert.deepEqual(res.error?.details?.deletedIds, ["1"], mode);
      assert.match(res.error?.hint ?? "", /Запрос на удаление 2 уже ушёл/, mode);
    } finally {
      await r.close();
    }
  }

  // OpenSession HTTP 500 обрывает пакет сразу с not_sent.
  const loginFail = new HcmRuntime({
    name: "t",
    baseUrl: "http://127.0.0.1:9/",
    timeoutMs: 1000,
    maxResponseBytes: 1024 * 1024,
    outputLimitBytes: 65536,
    runtimeDir: scratchRuntimeDir,
    permissions: { write: true, execute: false },
    username: "u",
    password: "p",
    fetch: async () => new Response("err", { status: 500 }),
  });
  try {
    const res = await loginFail.call("objects.delete", {
      ids: ["1", "2"],
      dbName: "wt_data",
      permanent: true,
    });
    assert.equal(res.error?.code, "PLATFORM_HTTP");
    assert.equal(res.error?.mutationOutcome, "not_sent");
  } finally {
    await loginFail.close().catch(() => undefined);
  }
});

test("objects.create({ preview: true }) и objects.patch({ patchFiles }) в ядре, MCP и SDK", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wtctl-obj-feat-"));
  const docs = new Map([
    ["1", "<group><id>1</id><name>A</name><comment>old</comment></group>"],
    ["2", "<group><id>2</id><name>B</name></group>"],
  ]);
  const ro = fakeRuntime(groupScript(docs), { permissions: { write: false, execute: false } });
  const rw = fakeRuntime(groupScript(docs), { permissions: { write: true, execute: false } });
  try {
    const bomFile = join(dir, "desc.txt");
    writeFileSync(bomFile, "\uFEFFПривет\nСтрока 2", "utf8");
    const badUtf8 = join(dir, "cp1251.txt");
    writeFileSync(badUtf8, Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]));
    const huge = join(dir, "huge.txt");
    writeFileSync(huge, "");
    truncateSync(huge, 16 * 1024 * 1024 + 1);

    // objects.create({ preview: true }): эффект read, проверка полей/дат/базы, без getNewObjectId/putDoc.
    assert.equal(ro.runtime.getOperationEffect("objects.create", { preview: true }), "read");
    assert.equal(ro.runtime.getOperationEffect("objects.create", {}), "write");
    const preview: CreatePreviewData = unwrap(
      await new HcmClient(ro.runtime).create({
        type: "group",
        data: { name: "G", position_name: "copy" },
        preview: true,
      }),
    );
    assert.deepEqual(preview, {
      preview: true,
      type: "group",
      formUrl: "x-local://wtv/wtv_group.xmd",
      dbName: "wt_data",
      serverFilled: ["position_name"],
    });
    assert.equal(
      ro.server.calls.some((c) => /getNewObjectId|putDoc/.test(c.id)),
      false,
    );
    for (const [args, code] of [
      [{ type: "group", data: { nope: "1" }, preview: true }, "UNKNOWN_FIELD"],
      [{ type: "group", data: { full_label: "x" }, preview: true }, "INVALID_ARGUMENT"],
      [{ type: "group", data: { created_at: "17.05.2026" }, preview: true }, "INVALID_ARGUMENT"],
      [
        { type: "group", data: { name: "G" }, dbName: "missing_db", preview: true },
        "INVALID_ARGUMENT",
      ],
    ] as const)
      assert.equal((await ro.runtime.call("objects.create", args)).error?.code, code);

    // patchFiles: BOM снимается, работает с preview:true при чтении, конфликты и плохие файлы отклоняются.
    const patchPrev = unwrap(
      await new HcmClient(ro.runtime).patch({
        id: "1",
        patchFiles: { comment: bomFile },
        preview: true,
      }),
    );
    assert.deepEqual(patchPrev.changes, [
      { op: "set", path: "comment", before: "old", after: "Привет\nСтрока 2" },
    ]);
    for (const bad of [
      { id: "1", patch: { comment: "x" }, patchFiles: { comment: bomFile } },
      { id: "1", patch: [{ op: "remove", path: "comment" }], patchFiles: { comment: bomFile } },
      { id: "1", remove: ["comment"], patchFiles: { comment: bomFile } },
      { id: "1", patch: 123, patchFiles: { comment: bomFile } },
    ]) {
      const r = await rw.runtime.call("objects.patch", bad);
      assert.equal(r.error?.code, "INVALID_ARGUMENT");
      assert.equal(r.error?.mutationOutcome, "not_sent");
    }
    for (const [file, code] of [
      [join(dir, "absent.txt"), "FILE_UNREADABLE"],
      [dir, "FILE_UNREADABLE"],
      [badUtf8, "FILE_UNREADABLE"],
      [huge, "FILE_TOO_LARGE"],
    ] as const) {
      assert.equal(
        (await rw.runtime.call("objects.patch", { id: "1", patchFiles: { comment: file } })).error
          ?.code,
        code,
      );
    }

    // MCP: абсолютный путь и предел 16 МиБ (включая runtime.batch), WRITE_DISABLED раньше диска, delete ids.
    const roTools = new HcmMcpTools(ro.runtime);
    assert.equal(
      mcpJson(
        await roTools.invoke("hcm_object_create", {
          type: "group",
          data: { name: "N" },
          preview: true,
        }),
      ).ok,
      true,
    );
    assert.equal(
      mcpJson(
        await roTools.invoke("hcm_object_patch", {
          id: "1",
          patchFiles: { comment: bomFile },
          preview: true,
        }),
      ).ok,
      true,
    );
    assert.equal(
      mcpJson(
        await roTools.invoke("hcm_object_patch", {
          id: "1",
          patchFiles: { comment: "rel.txt" },
          preview: true,
        }),
      ).error?.code,
      "mcp.file_unreadable",
    );
    assert.equal(
      mcpJson(
        await roTools.invoke("hcm_object_patch", {
          id: "1",
          patchFiles: { comment: huge },
          preview: true,
        }),
      ).error?.code,
      "mcp.file_too_large",
    );
    assert.equal(
      mcpJson(
        await roTools.invoke("hcm_object_patch", { id: "1", patchFiles: { comment: "rel.txt" } }),
      ).error?.code,
      "WRITE_DISABLED",
    );
    const batchRel = mcpJson(
      await roTools.invoke("hcm_api_read", {
        operationId: "runtime.batch",
        args: {
          steps: [
            {
              id: "objects.patch",
              args: { id: "1", patchFiles: { comment: "rel.txt" }, preview: true },
            },
          ],
        },
      }),
    );
    assert.equal(
      (batchRel.data as { results: { error?: { code?: string } }[] }).results[0]?.error?.code,
      "mcp.file_unreadable",
    );

    const rwTools = new HcmMcpTools(rw.runtime);
    assert.equal(
      mcpJson(
        await rwTools.invoke("hcm_object_patch", {
          id: "1",
          patch: { name: "B" },
          patchFiles: { comment: bomFile },
        }),
      ).ok,
      true,
    );
    assert.match(docs.get("1")!, /<name>B<\/name>.*<comment>Привет&#10;Строка 2<\/comment>/);
    // Ключ __proto__ в patchFiles не теряется молча (доходит до проверки формы, а не noop).
    const protoPreview = await ro.runtime.call("objects.patch", {
      id: "1",
      patchFiles: Object.fromEntries([["__proto__", bomFile]]),
      preview: true,
    });
    assert.equal(protoPreview.error?.code, "UNKNOWN_FIELD");

    assert.equal(
      (
        mcpJson(await rwTools.invoke("hcm_object_delete", { ids: ["1", "2"], permanent: true }))
          .data as BatchDeletedObjectsData
      ).deleted,
      2,
    );

    // MCP учитывает DELETE_PARTIAL_FAILED в счётчике потерь связи.
    const netDocs = new Map([["1", "<group><id>1</id></group>"]]);
    const netBase = groupScript(netDocs);
    const net = fakeRuntime(
      {
        ...netBase,
        "native.lds.loadDoc": (a) => {
          if (parsePhysicalDocumentId(String(a.url)) === "2")
            throw new WsHcmApiError("http", "ECONNRESET", { details: { network: "reset" } });
          return (netBase["native.lds.loadDoc"] as (x: Record<string, unknown>) => unknown)(a);
        },
      },
      { permissions: { write: true, execute: false } },
    );
    try {
      const netTools = new HcmMcpTools(net.runtime);
      const firstNet = mcpJson(
        await netTools.invoke("hcm_object_delete", { ids: ["2"], permanent: true }),
      );
      assert.equal(firstNet.error?.code, "PLATFORM_HTTP");
      assert.equal(firstNet.error?.mutationOutcome, "not_sent");
      const partial = mcpJson(
        await netTools.invoke("hcm_object_delete", { ids: ["1", "2"], permanent: true }),
      );
      assert.equal(partial.error?.code, "DELETE_PARTIAL_FAILED");
      assert.match(partial.error?.hint ?? "", /Уже несколько запросов подряд/);
    } finally {
      await net.runtime.close();
    }
  } finally {
    await ro.runtime.close();
    await rw.runtime.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI: object create --preview, object patch --set-file, object delete --ids / TTY и вывод в human.ts", async () => {
  const { io } = stubIo();
  assert.deepEqual(
    await commandInvocation(
      parseArguments(["object", "create", "group", "-s", "name=A", "--preview"]),
      io,
    ),
    { operationId: "objects.create", args: { type: "group", data: { name: "A" }, preview: true } },
  );
  assert.deepEqual(
    await commandInvocation(
      parseArguments([
        "object",
        "patch",
        "0x1",
        "--set-file",
        "comment=dir/a=b.html",
        "--set-file",
        "custom_elems.custom_elem[name=k].value=c.txt",
        "--preview",
      ]),
      io,
    ),
    {
      operationId: "objects.patch",
      args: {
        id: "0x1",
        patchFiles: { comment: "dir/a=b.html", "custom_elems.custom_elem[name=k].value": "c.txt" },
        preview: true,
      },
    },
  );
  await assert.rejects(
    commandInvocation(
      parseArguments(["object", "patch", "0x1", "--set-file", "c=a.txt", "--set-file", "c=b.txt"]),
      io,
    ),
    /больше одного раза/,
  );
  for (const argv of [
    ["object", "delete", "group", "0x1", "0x2", "--permanent"],
    ["object", "delete", "--ids", "0x1,0x2", "--type", "group", "--permanent"],
    ["object", "delete", "--ids", "0x1", "--ids", "0x2", "--type", "group", "--permanent"],
  ]) {
    assert.deepEqual(await commandInvocation(parseArguments(argv), io), {
      operationId: "objects.delete",
      args: { ids: ["0x1", "0x2"], type: "group", permanent: true },
    });
  }

  // Интерактивное подтверждение TTY для пакетного удаления и форматы human/csv/raw/ошибок.
  const docs = new Map([
    ["1", "<group><id>1</id></group>"],
    ["2", "<group><id>2</id></group>"],
  ]);
  const { runtime } = fakeRuntime(groupScript(docs));
  const questions: string[] = [];
  const tty = stubIo({
    stdoutIsTTY: true,
    stderrIsTTY: true,
    confirm: async (q) => {
      questions.push(q);
      return true;
    },
  });
  try {
    assert.equal(
      await runCli(["object", "delete", "1", "2"], tty.io, {
        loadConfiguration: async () => runtime.config,
        createRuntime: () => runtime,
        runMcp: async () => {},
      }),
      0,
    );
    assert.match(questions[0] ?? "", /Удалить 2 объекта/);
    assert.match(stripAnsi(tty.stderr.join("")), /Объектов:\s+2/);
    assert.match(stripAnsi(tty.stdout.join("")), /Удалено 2 из 2/);
  } finally {
    await runtime.close();
  }

  const styler = createStyler(false);
  const createPrev = renderHuman(
    {
      ok: true,
      data: {
        preview: true,
        type: "group",
        formUrl: "x-local://wtv/g.xmd",
        dbName: "wt_data",
        serverFilled: ["position_name"],
      },
      meta: { operationId: "objects.create", connection: "t", durationMs: 1 },
    },
    { styler },
  ).text;
  assert.match(createPrev, /Предпросмотр создания.*position_name/s);

  assertFormatSupported("objects.delete", "csv", { ids: ["1", "2"] });
  const batchData = {
    items: [
      {
        id: "1",
        mutationId: "m1",
        mutationOutcome: "confirmed",
        verification: "catalog",
        catalog: "groups",
      },
      { id: "2", error: { code: "TYPE_MISMATCH", message: "Другой тип." } },
    ],
    total: 2,
    deleted: 1,
    failed: 1,
  };
  assert.equal(extractTable("objects.delete", batchData)?.rows.length, 2);
  assert.equal(
    (
      renderRaw({
        ok: true,
        data: batchData,
        meta: { operationId: "objects.delete", connection: "t", durationMs: 1 },
      }) as { text: string }
    ).text,
    "1\n",
  );
  assert.match(
    formatHumanError(
      {
        ok: false,
        error: {
          code: "DELETE_PARTIAL_FAILED",
          message: "Сбой.",
          mutationOutcome: "indeterminate",
          details: { deletedIds: ["1", "2"], failedId: "3" },
        },
        meta: { operationId: "objects.delete", connection: "t", durationMs: 1 },
      },
      styler,
    ),
    /Удалено до сбоя \(2\): 1, 2.*Сбой на объекте: 3/s,
  );
});
