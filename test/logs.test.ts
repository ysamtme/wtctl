import assert from "node:assert/strict";
import { test } from "node:test";
import { LogReader, parseLogEvents, parseLogReport, type LogGateway } from "../src/logs.js";
import { HcmMcpTools } from "../src/mcp/server.js";
import { escapeXml } from "../src/protocol/xml.js";
import { HcmClient } from "../src/sdk.js";
import { fakeRuntime } from "./fake-server.js";
import { mcpJson } from "./mcp-json.js";

const file = "xhttp_2026-09-30.log";
const notice = (bytes: number): string =>
  `Показано последние ${bytes} байт файла. Для просмотра всего файла его нужно сохранить.\n`;
function report(
  name = file,
  size = "1000",
  url = `x-local://Logs/${encodeURIComponent(name)}`,
): string {
  const values = ["Основной журнал", "30.09.2026", name, size, "xhttp", "false", url];
  return `<data><rs><r><cs>${values.map((value, index) => `<c><t>${escapeXml(value)}</t>${index === 3 ? `<r>${escapeXml(size)}</r>` : ""}</c>`).join("")}</cs></r></rs></data>`;
}
function fixture(
  initial = "12:00:00 [r1] INFO started\n12:00:01 [r2] ERROR failed\n    at frame\n",
) {
  const calls: Array<{ id: string; target: unknown; args: Record<string, unknown> }> = [];
  let body = initial;
  let size = "1000";
  let includeNotice = true;
  const gateway: LogGateway = {
    async call(id, args) {
      calls.push({ id, target: args.target, args });
      assert.equal(id, "native.rpc.call");
      if (args.target === "tools_report.server_log_report") {
        const arguments_ = args.args as Array<{ lexicalValue: string }>;
        assert.equal(
          decodeURIComponent(arguments_[0]!.lexicalValue),
          "<func_params><server_log_report><type_id>all</type_id><show_alert>false</show_alert></server_log_report></func_params>",
        );
        return { valueType: "string", lexicalValue: report(file, size) };
      }
      assert.equal(args.target, "tools.load_url_data_server");
      const supplied = args.args as Array<{ valueType: string; lexicalValue: string }>;
      assert.equal(supplied[0]?.lexicalValue, `x-local://Logs/${file}`);
      return {
        valueType: "string",
        lexicalValue: includeNotice ? notice(Number(supplied[1]!.lexicalValue)) + body : body,
      };
    },
  };
  return {
    reader: new LogReader(gateway, { maxResponseBytes: 1024 * 1024 }),
    calls,
    update(value: string, sizeValue = size) {
      body = value;
      size = sizeValue;
    },
    tail(value = true) {
      includeNotice = value;
    },
  };
}

/** Моделирует ветки поставляемой версии для файла, который допускает чтение диапазона, но отклоняет LoadUrlData.
 * Проверяется выбор маршрута, а не права совместного доступа у процесса сервера, пишущего лог. */
function rangeOnlyLog(initial: string) {
  let content = Buffer.from(initial, "utf8");
  let present = true;
  let beforeLoad: (() => void) | undefined;
  let afterLoad: (() => void) | undefined;
  let overrideNotice: string | undefined;
  let dateSeconds = "1790726400";
  const ranges: Array<{ valueType: string; lexicalValue: string }> = [];
  let reports = 0;
  let fileOpens = 0;
  const gateway: LogGateway = {
    async call(id, args) {
      assert.equal(id, "native.rpc.call");
      if (args.target === "tools_report.server_log_report") {
        reports++;
        return {
          valueType: "string",
          lexicalValue: present
            ? report(file, String(content.length)).replace(
                "<t>30.09.2026</t>",
                `<t>30.09.2026</t><r>${dateSeconds}</r>`,
              )
            : "<data/>",
        };
      }
      assert.equal(args.target, "tools.load_url_data_server");
      const supplied = args.args as Array<{ valueType: string; lexicalValue: string }>;
      assert.equal(supplied[0]?.lexicalValue, `x-local://Logs/${file}`);
      const range = supplied[1]!;
      ranges.push(range);
      beforeLoad?.();
      const count = Number(range.lexicalValue);
      if (range.valueType === "null" || content.length < count)
        throw new Error("LoadUrlData sharing violation in range-compatible fixture");
      assert.equal(range.valueType, "integer");
      assert.ok(Number.isSafeInteger(count) && count >= 0);
      // Источник возвращает пустое значение до открытия файла для диапазона (0, 0).
      if (count > 0) fileOpens++;
      const result =
        (overrideNotice ?? notice(count)) +
        content.subarray(content.length - count).toString("utf8");
      afterLoad?.();
      return { valueType: "string", lexicalValue: result };
    },
  };
  return {
    reader: new LogReader(gateway, { maxResponseBytes: 1024 * 1024 }),
    ranges,
    get reports() {
      return reports;
    },
    get fileOpens() {
      return fileOpens;
    },
    update(text: string) {
      content = Buffer.from(text, "utf8");
    },
    remove() {
      present = false;
    },
    beforeRead(hook: () => void) {
      beforeLoad = hook;
    },
    afterRead(hook: () => void) {
      afterLoad = hook;
    },
    setNotice(value: string) {
      overrideNotice = value;
    },
    setDateSeconds(value: string) {
      dateSeconds = value;
    },
  };
}

test("отчёт о логах сервера разбирает прямые ячейки таблицы, пустые отчёты и имена файлов в кавычках без исполняемой подстановки", async () => {
  const named = "quoted 'log'_2026-09-30.log";
  const parsed = parseLogReport(report(named, "9007199254740993"));
  assert.equal(parsed[0]?.sizeBytes, "9007199254740993");
  assert.equal(parsed[0]?.name, named);
  assert.equal(parsed[0]?.dateHint, "2026-09-30");
  assert.equal(parsed[0]?.url, `x-local://Logs/${encodeURIComponent(named)}`);
  assert.deepEqual(parseLogReport("<data/>"), []);
  assert.deepEqual(parseLogReport("<data><rs/></data>"), []);
  assert.throws(() => parseLogReport("<other/>"), /в неожиданном виде/);
  assert.throws(() => parseLogReport("<data><rs><r><cs><c/></cs></r></rs></data>"));
  assert.throws(() => parseLogReport(report(file, "not-a-size")), /размер файла/);
  assert.throws(
    () => parseLogReport(report(file, "1000", "x-local://wtv/private.log")),
    /папки Logs/,
  );
});

test("чтение лога проверяет границы и имена файлов из списка до RPC загрузки, затем убирает только известное замечание о хвосте", async () => {
  const mock = fixture();
  for (const name of [
    "../private.log",
    "x-local://Logs/%2fprivate.log",
    "x-local://wtv/private.log",
    "a\u0000.log",
  ])
    await assert.rejects(mock.reader.read({ file: name }));
  assert.equal(mock.calls.length, 0);
  await assert.rejects(mock.reader.read({ file, tailBytes: 0 }), /больше нуля/);
  await assert.rejects(mock.reader.read({ file, tailBytes: 1000000 }), /tailBytes/);
  await assert.rejects(
    mock.reader.read({ file, full: true, tailBytes: 512 }),
    /full или tailBytes/,
  );
  await assert.rejects(mock.reader.read({ file: "absent.log" }), /нет среди логов/);
  assert.equal(mock.calls.filter((call) => call.target === "tools.load_url_data_server").length, 0);
  mock.tail();
  const read = await mock.reader.read({ file, tailBytes: 512 });
  assert.equal(read.serverTailNotice, true);
  assert.equal(read.truncated, true);
  assert.ok(read.text.startsWith("12:00:00"));
  assert.equal(read.requestedTailBytes, 512);
  assert.equal(read.fingerprint.length, 64);
  mock.update("large", "1000000");
  const before = mock.calls.filter((call) => call.target === "tools.load_url_data_server").length;
  await assert.rejects(mock.reader.read({ file, full: true }), /целиком не помещается/);
  assert.equal(
    mock.calls.filter((call) => call.target === "tools.load_url_data_server").length,
    before,
  );
});

test("разбор событий сохраняет многострочные стеки, неполный текст в начале, метки времени с миллисекундами и подсказки о дате в местном времени сервера", () => {
  const events = parseLogEvents(
    "continued stack\r\n12:00:00.123 [request-1] ERROR exception\r\n    at first\r\n    at second\r\n12:00:01 INFO done",
    "2026-09-30",
    true,
  );
  assert.equal(events.length, 3);
  assert.equal(events[0]?.partialBeginning, true);
  assert.equal(events[1]?.time, "12:00:00.123");
  assert.equal(events[1]?.dateHint, "2026-09-30");
  assert.equal(events[1]?.context, "request-1");
  assert.equal(events[1]?.level, "error");
  assert.equal(
    events[1]?.text,
    "12:00:00.123 [request-1] ERROR exception\n    at first\n    at second",
  );
  assert.equal(events[1]?.lineStart, 2);
  assert.equal(events[1]?.lineEnd, 4);
  assert.equal(events[2]?.level, "info");
  // Разрыв, которым кончается файл, — не строка последнего события; строки с отказом — ошибки.
  const refusals = parseLogEvents(
    "12:00:00 [a] Unknown method: get_versio\n12:00:01 [a] Доступ запрещён\n12:00:02 [a] Файл уже открыт в другой программе:\n12:00:03 [a] Invalid tag character: 32\n",
  );
  assert.deepEqual(
    refusals.map((event) => event.level),
    ["error", "error", "error", "error"],
  );
  assert.equal(refusals[3]?.text, "12:00:03 [a] Invalid tag character: 32");
});

test("поиск включает продолжение текста события и отклоняет страницы с изменившимся отпечатком, а не пропускает события молча", async () => {
  const mock = fixture();
  const result = await mock.reader.search({
    file,
    text: "frame",
    context: "R2",
    level: "error",
    limit: 1,
  });
  assert.equal(result.matches, 1);
  assert.equal(result.events[0]?.context, "r2");
  const page = await mock.reader.search({ file, limit: 1 });
  assert.equal(page.nextOffset, 1);
  const next = await mock.reader.search({
    file,
    limit: 1,
    offset: page.nextOffset!,
    expectedFingerprint: page.fingerprint,
  });
  assert.equal(next.events[0]?.sequence, 2);
  mock.update("12:00:03 ERROR changed\n");
  await assert.rejects(
    mock.reader.search({ file, offset: 1, expectedFingerprint: page.fingerprint }),
    /изменился между страницами/,
  );
  await assert.rejects(mock.reader.list({ startDate: "2026-02-31" }), /ГГГГ-ММ-ДД/);
  assert.equal(
    (await mock.reader.list({ type: "xhttp", startDate: "2026-09-30", endDate: "2026-09-30" }))
      .total,
    1,
  );
});

test("поиск классифицирует законченные многострочные тела без ложных срабатываний от контекста", async () => {
  const source = [
    "12:00:00 [critical-request] Processing request",
    "System.Exception: Unicode ошибка 😀",
    "    at frame",
    "12:00:01 [error] Processing next request",
    "    completed normally",
    "12:00:02 WARNING request delayed",
    "System.Exception: timeout",
    "12:00:03 ERROR request failed",
    "FATAL resource unavailable",
    "12:00:04 INFO request finished",
    "WARNING response delayed",
  ].join("\r\n");
  const mock = fixture(source);
  const errors = await mock.reader.search({ file, level: "error" });
  assert.equal(errors.matches, 2);
  assert.deepEqual(
    errors.events.map((event) => event.sequence),
    [1, 3],
  );
  assert.equal(errors.events[0]?.context, "critical-request");
  assert.equal(errors.events[0]?.message, "Processing request");
  assert.equal(errors.events[0]?.text, source.split("\r\n").slice(0, 3).join("\n"));
  assert.equal(errors.events[0]?.lineStart, 1);
  assert.equal(errors.events[0]?.lineEnd, 3);
  assert.deepEqual(
    parseLogEvents(source).map((event) => event.level),
    ["error", "normal", "error", "critical", "warning"],
  );
  const critical = await mock.reader.search({ file, level: "critical" });
  assert.equal(critical.matches, 1);
  assert.equal(critical.events[0]?.sequence, 4);
});

test("слежение распознаёт неизменные окна, перекрытие при дописывании и разрывы при ротации, не выдумывая смещение в байтах", async () => {
  const mock = fixture("12:00:00 INFO first\n12:00:01 INFO second\n");
  const first = await mock.reader.follow({ file });
  assert.equal(first.events.length, 2);
  const stable = await mock.reader.follow({ file, cursor: first.cursor });
  assert.equal(stable.changed, false);
  assert.deepEqual(stable.events, []);
  mock.update("12:00:00 INFO first\n12:00:01 INFO second\n12:00:02 ERROR third\n", "1200");
  const next = await mock.reader.follow({ file, cursor: stable.cursor });
  assert.equal(next.events.length, 1);
  assert.equal(next.events[0]?.message, "ERROR third");
  assert.equal(next.gapPossible, false);
  mock.update("12:10:00 INFO rotated\n", "100");
  const rotated = await mock.reader.follow({ file, cursor: next.cursor });
  assert.equal(rotated.gapPossible, true);
  assert.equal(rotated.resetReason, "file-size-decreased");
  const count = mock.calls.length;
  await assert.rejects(
    mock.reader.follow({ file: "other.log", cursor: rotated.cursor }),
    /другого файла лога/,
  );
  await assert.rejects(mock.reader.follow({ file, cursor: "not-a-cursor" }), /cursor неверен/);
  assert.equal(mock.calls.length, count);
});

test("слежение сообщает о неоднозначных повторных событиях, а не пропускает молча новые одинаковые сообщения", async () => {
  const mock = fixture("12:00:00 ERROR repeated\n12:00:00 ERROR repeated\n");
  const first = await mock.reader.follow({ file });
  mock.update(
    "12:00:00 ERROR repeated\n12:00:00 ERROR repeated\n12:00:00 ERROR repeated\n",
    "1300",
  );
  const next = await mock.reader.follow({ file, cursor: first.cursor });
  assert.equal(next.gapPossible, true);
  assert.equal(next.resetReason, "ambiguous-overlap");
  assert.equal(
    next.events.length,
    3,
    "return the complete bounded window when an overlap is ambiguous",
  );
});

test("логи с чтением диапазона берут ограниченный диапазон для хвоста по умолчанию и для полного чтения, сохраняя запрошенный режим и целые события", async () => {
  const source = "12:00:00 INFO own first\n12:00:01 ERROR own second\n";
  const bytes = Buffer.byteLength(source);
  const mock = rangeOnlyLog(source);
  const tail = await mock.reader.read({ file });
  assert.equal(tail.text, source);
  assert.equal(tail.requestedMode, "tail");
  assert.ok(tail.requestedTailBytes! > bytes);
  assert.equal(tail.effectiveTailBytes, bytes);
  assert.equal(tail.sizeBytesBefore, String(bytes));
  assert.equal(tail.sizeBytesAfter, String(bytes));
  assert.equal(tail.serverTailNotice, true, "equal-size range still has the stock tail notice");
  assert.equal(tail.truncated, false, "the range notice alone does not prove truncation");
  const full = await mock.reader.read({ file, full: true });
  assert.equal(full.text, source);
  assert.equal(full.requestedMode, "full");
  assert.equal(full.requestedTailBytes, undefined);
  assert.equal(full.effectiveTailBytes, bytes);
  assert.equal(full.truncated, false);
  const search = await mock.reader.search({ file, full: true });
  assert.equal(search.events[0]?.partialBeginning, undefined);
  const followed = await mock.reader.follow({ file });
  assert.equal(followed.events[0]?.partialBeginning, undefined);
  assert.equal(followed.windowTruncated, false);
  assert.deepEqual(
    mock.ranges,
    Array.from({ length: 4 }, () => ({ valueType: "integer", lexicalValue: String(bytes) })),
  );
  assert.equal(mock.reports, 8, "every successful range has a report before and after");
});

test("рост хвоста сохраняет фактический диапазон в запросе и обновлённый размер и не выдаёт результат за полный запрошенный хвост", async () => {
  const original = "12:00:00 INFO before\n";
  const grown = original + "12:00:01 ERROR appended\n";
  const mock = rangeOnlyLog(original);
  mock.beforeRead(() => mock.update(grown));
  const read = await mock.reader.read({ file, tailBytes: 512 });
  const effective = Buffer.byteLength(original);
  assert.equal(read.requestedTailBytes, 512);
  assert.equal(read.effectiveTailBytes, effective);
  assert.equal(read.text, Buffer.from(grown).subarray(-effective).toString("utf8"));
  assert.equal(read.sizeBytesBefore, String(effective));
  assert.equal(read.sizeBytesAfter, String(Buffer.byteLength(grown)));
  assert.equal(read.file.sizeBytes, read.sizeBytesAfter);
  assert.equal(read.truncated, true);
  assert.equal(mock.ranges.length, 1, "growth does not cause a content retry");
});

test("полный диапазон отбрасывает устаревший текст, если лог вырос, уменьшился или исчез до второго отчёта", async () => {
  for (const change of ["grow", "shrink", "missing", "date-metadata"] as const) {
    const original = "12:00:00 INFO snapshot\n";
    const mock = rangeOnlyLog(original);
    mock.afterRead(() => {
      if (change === "missing") mock.remove();
      else if (change === "date-metadata") mock.setDateSeconds("1790726401");
      else mock.update(change === "grow" ? original + "12:00:01 INFO new\n" : "short");
    });
    await assert.rejects(mock.reader.read({ file, full: true }), { code: "LOG_CHANGED" });
    assert.equal(mock.ranges.length, 1, "no hidden retry or second content read");
    assert.equal(mock.reports, 2);
  }
});

test("замечание о диапазоне сверяется с фактическими байтами, а его отсутствие не может подтвердить полный диапазон", async () => {
  const wrong = rangeOnlyLog("12:00:00 INFO small\n");
  wrong.setNotice(notice(512));
  await assert.rejects(wrong.reader.read({ file, tailBytes: 512 }), {
    code: "LOG_RESPONSE_INVALID",
  });
  const missing = rangeOnlyLog("12:00:00 INFO small\n");
  missing.setNotice("");
  await assert.rejects(missing.reader.read({ file, full: true }), { code: "LOG_CHANGED" });
  assert.equal(missing.reports, 2);
});

test("пустые логи дают RPC с нулевым диапазоном при двух совпавших отчётах", async () => {
  const mock = rangeOnlyLog("");
  const read = await mock.reader.read({ file, full: true });
  assert.equal(read.text, "");
  assert.equal(read.effectiveTailBytes, 0);
  assert.equal(read.serverTailNotice, true);
  assert.equal(read.truncated, false);
  assert.equal(read.sizeBytesBefore, "0");
  assert.equal(read.sizeBytesAfter, "0");
  assert.deepEqual(mock.ranges, [{ valueType: "integer", lexicalValue: "0" }]);
  assert.equal(mock.fileOpens, 0);
  assert.equal(mock.reports, 2);
  const grown = rangeOnlyLog("");
  grown.afterRead(() => grown.update("12:00:00 INFO new\n"));
  await assert.rejects(grown.reader.read({ file }), { code: "LOG_CHANGED" });
  assert.equal(grown.ranges.length, 1);
  const malformed = rangeOnlyLog("");
  malformed.setNotice(notice(0) + "unexpected body");
  await assert.rejects(malformed.reader.read({ file, full: true }), {
    code: "LOG_RESPONSE_INVALID",
  });
});

test("64-битные размеры из отчёта остаются как записаны, а диапазоны хвоста остаются ограниченными безопасными целыми", async () => {
  let loads = 0;
  const size = "18446744073709551615";
  const gateway: LogGateway = {
    async call(_id, args) {
      if (args.target === "tools_report.server_log_report")
        return { valueType: "string", lexicalValue: report(file, size) };
      loads++;
      assert.deepEqual((args.args as unknown[])[1], { valueType: "integer", lexicalValue: "64" });
      return { valueType: "string", lexicalValue: notice(64) + "tail" };
    },
  };
  const reader = new LogReader(gateway, { maxResponseBytes: 1024 });
  const read = await reader.read({ file, tailBytes: 64 });
  assert.equal(read.file.sizeBytes, size);
  assert.equal(read.sizeBytesBefore, size);
  assert.equal(read.sizeBytesAfter, size);
  assert.equal(read.effectiveTailBytes, 64);
  assert.equal(read.truncated, true);
  await assert.rejects(reader.read({ file, full: true }), { code: "LOG_TOO_LARGE" });
  assert.equal(loads, 1);
});

test("короткое имя типа лога выбирает свежий файл в SDK/MCP, поддерживает смену дня в follow и даёт подсказку при INVALID_LOG_FILE", async () => {
  let day = "2026-09-30";
  const bodyByFile: Record<string, string> = {
    "xhttp_2026-09-29.log": "10:00:00 INFO old\n",
    "xhttp_2026-09-30.log": "12:00:00 INFO today\n",
    "xhttp_2026-10-01.log": "00:00:01 ERROR nextday\n",
    "ot_registry_import_2026-09-30.log": "13:00:00 ERROR import\n",
    "отчет выгрузки_2026-09-30.log": "14:00:00 INFO ok\n",
  };
  const { runtime } = fakeRuntime({
    "native.rpc.call": (args) => {
      if (args.target === "tools_report.server_log_report") {
        const names = Object.keys(bodyByFile).filter(
          (n) => day === "2026-10-01" || !n.includes("10-01"),
        );
        const rows = names
          .map((name) => {
            const len = String(Buffer.byteLength(bodyByFile[name]!, "utf8"));
            return `<r><cs>${["Лог", "", name, len, "xhttp", "false", `x-local://Logs/${name}`]
              .map((v, i) => `<c><t>${escapeXml(v)}</t>${i === 3 ? `<r>${len}</r>` : ""}</c>`)
              .join("")}</cs></r>`;
          })
          .join("");
        return { valueType: "string", lexicalValue: `<data><rs>${rows}</rs></data>` };
      }
      const [u, b] = args.args as { lexicalValue: string }[];
      const name = decodeURIComponent(u!.lexicalValue.replace("x-local://Logs/", ""));
      return {
        valueType: "string",
        lexicalValue: notice(Number(b!.lexicalValue)) + bodyByFile[name]!,
      };
    },
  });
  const client = new HcmClient(runtime);
  const tools = new HcmMcpTools(runtime);
  try {
    const sdkRead = await client.readLog({ file: "xhttp" });
    assert.equal((sdkRead.data as { file: string }).file, "xhttp_2026-09-30.log");
    assert.equal(sdkRead.meta.resultId, undefined);
    assert.equal(
      (
        mcpJson(
          await tools.invoke("hcm_logs_search", { file: "ot_registry_import", level: "error" }),
        ).data as { matches: number }
      ).matches,
      1,
    );
    assert.equal(
      ((await client.readLog({ file: "отчет выгрузки" })).data as { file: string }).file,
      "отчет выгрузки_2026-09-30.log",
    );

    const first = mcpJson(await tools.invoke("hcm_logs_follow", { file: "xhttp" })).data as {
      file: string;
      cursor: string;
    };
    assert.equal(first.file, "xhttp_2026-09-30.log");
    assert.equal(
      (
        mcpJson(await tools.invoke("hcm_logs_follow", { file: "xhttp", cursor: first.cursor }))
          .data as { changed: boolean }
      ).changed,
      false,
    );
    assert.equal(
      mcpJson(
        await tools.invoke("hcm_logs_follow", { file: "ot_registry_import", cursor: first.cursor }),
      ).error?.code,
      "INVALID_LOG_CURSOR",
    );

    day = "2026-10-01";
    const next = mcpJson(
      await tools.invoke("hcm_logs_follow", { file: "xhttp", cursor: first.cursor }),
    ).data as {
      file: string;
      gapPossible: boolean;
      events: { text: string }[];
    };
    assert.equal(next.file, "xhttp_2026-10-01.log");
    assert.equal(next.gapPossible, true);
    assert.match(next.events[0]?.text ?? "", /nextday/);

    assert.equal((await client.readLog({ file: "missing_type" })).error?.code, "LOG_NOT_FOUND");
    for (const bad of ["../x.log", "x.txt", "x-local://wtv/x.log", "   "]) {
      const inv = await client.readLog({ file: bad });
      assert.equal(inv.error?.code, "INVALID_LOG_FILE", bad);
      assert.match(inv.error?.hint ?? "", /\.log.*xhttp.*client\.listLogs/, bad);
    }
  } finally {
    await runtime.close();
  }
});
