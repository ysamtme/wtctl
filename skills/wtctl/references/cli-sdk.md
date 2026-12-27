# Команда `wtctl`, SDK, несколько операций одним вызовом

## Как запустить

Если `wtctl` есть в `PATH`, вызывай `wtctl`. Если нет, команду для этого компьютера называет раздел «На этом компьютере» в конце этой темы. В тексте навыка этого раздела нет: там прочитай тему через `hcm_guide {topic:"cli-sdk"}`.

Точку входа SDK без подключения к серверу и чтения файла подключений отдают `wtctl sdk path` (`--format raw` — чистый путь к `dist/index.js`, `--json` — `{"path","url","version"}`) и поле `data.sdk` (`{"path","url"}`) в `wtctl version --json`.

Подключение команда и SDK берут из файла подключений и переменных своей оболочки; переменные из записи MCP-сервера им не видны. Файл называют `--config` или `WTCTL_CONFIG` (в SDK — `loadConfig({ configPath })`), иначе — файл по умолчанию; путь файла показывает `wtctl config path`. Подключение в файле выбирает первое заданное из `--connection ИМЯ` (в SDK — `loadConfig({ connection })`), `WTCTL_CONNECTION`, `defaultConnection` файла. `WTCTL_URL`, `WTCTL_USERNAME`, `WTCTL_PASSWORD` задают подключение без файла: при файле из `--config` или `WTCTL_CONFIG` они не действуют, а заданная `WTCTL_URL` отключает файл по умолчанию.

Глобальные флаги `--output-limit-bytes N` (от 1024 до 33 554 432, до 32 МиБ) и `--timeout-ms N` (от 1 до 600 000 мс) перекрывают настройки файла подключений, переменные окружения и предел по умолчанию, в том числе при перенаправлении вывода и в pipe.

`wtctl help` показывает команды, `wtctl help КОМАНДА [ПОДКОМАНДА]` — аргументы и примеры одной команды. Сначала читай справку нужной команды, флаги не угадывай.

## Соответствие инструментам MCP

| Инструмент | Команда |
| --- | --- |
| `hcm_status`, `hcm_check` | `wtctl status`, `wtctl check` |
| `hcm_types`, `hcm_schema` | `wtctl types сотрудник`, `wtctl schema [ТИП] [--url АДРЕС] [--search логин]` (`ТИП` и `--url` можно задать вместе) |
| `hcm_query` | `wtctl query collaborators -w is_dismiss=false -f id,fullname --order "fullname, hire_date desc"` (все страницы — `--all`) |
| `hcm_xquery` | `wtctl query 'for $e in collaborators order by $e/fullname return $e' -f id,fullname` |
| `hcm_object_get` | `wtctl object get collaborator 0x5555555555555501 -f login,lastname`; несколько объектов — `wtctl object get 0x… 0x… -f login` или `--ids 0x…,0x…` |
| `hcm_object_create`, `_patch`, `_delete` | `wtctl object create ТИП -i object.json [--preview]` (или `-s поле=значение`), `object patch ТИП ID -i patch.json [--set-file ПУТЬ=ФАЙЛ] --preview` (`--resave` — сохранить и без правок), `object delete [ТИП] ID [ID …] --permanent` (или `--ids`); вместо `ТИП ID` годится `--url АДРЕС` |
| `hcm_script` | `wtctl exec --input-file script.js` или `wtctl exec --stdin` (`--json-result` сохраняет типы JSON); параметры кода — `--params-file params.json` или `-p ключ=значение` |
| `hcm_logs_list`, `hcm_logs_search`, `hcm_logs_read`, `hcm_logs_follow` | `wtctl logs list`, `logs search xhttp --level error --newest-first`, `logs read xhttp`, `logs tail xhttp -n 20 -f`, `logs follow xhttp --once --json` |
| `hcm_api_list`, `hcm_api_describe` | `wtctl api list`, `wtctl api describe ОПЕРАЦИЯ` |
| `hcm_api_read`, `_write`, `_execute` | `wtctl api call ОПЕРАЦИЯ --input-file args.json` |
| `hcm_result_read`, `hcm_result_export` | `wtctl result read ID`, `wtctl result export ID --to ФАЙЛ` |
| `hcm_guide` | `wtctl guide`, `wtctl guide ТЕМА` |

## Ввод и вывод

- JSON и многострочный код передавай файлом (`--input-file`) или через stdin (`--stdin`). На Windows обёртка `wtctl.cmd` обрезает многострочный позиционный аргумент по переносу строки, поэтому многострочный код для `wtctl exec` всегда передавай через `--input-file` или `--stdin`. `--args '…'` и `--where '…'` годятся для короткого JSON. Оболочки по-разному обрабатывают кавычки внутри аргумента; запись `\"` команда понимает в любой из них: `--where '{\"is_dismiss\":false}'`. В cmd весь JSON берут в двойные кавычки.
- Файл для `query` без `--catalog`: объект JSON — это все аргументы сразу (`{"catalog":"…","where":{…},"fields":[…],"order":[…],"limit":20,"startPosition":0}` или `{"query":"…","fields":[…],"limit":20,"startPosition":0}`), иначе — текст запроса XQuery. `--limit`, `--start-position`, `--fields` и `--order` в командной строке сильнее значений из файла.
- Формат вывода задаёт `--format auto|table|json|jsonl|csv|tsv|raw` (или переменная `WTCTL_FORMAT`; `--json` — синоним `--format json`):
  - `auto` (по умолчанию): в интерактивном терминале выводит читаемые таблицы, сводки, текст и читаемые ошибки; при перенаправлении (в скриптах и pipe) — одну строку JSON `{"ok":true,"data":…,"meta":…}` или `{"ok":false,"error":{"code","message","hint"},"meta":…}`;
  - `table`: читаемый вывод даже при перенаправлении;
  - `json`: ответ JSON (в терминале с отступами, при перенаправлении — одной строкой); в скриптах лучше указывать `--json` явно, чтобы не зависеть от `WTCTL_FORMAT`;
  - `jsonl`: по одному объекту JSON на строку для элементов списка без обёртки `{ok, data, meta}` (или один объект `data`);
  - `csv`, `tsv`: табличный экспорт для табличных команд (`query` в том числе с `--all`, `types`, `schema`, `logs list|search|follow`, `files list`, `rpc list`, `agent status`, `tasks list`, `object get --ids`, `object delete --ids`, `exec`, `config list`, `api list`, `check`, `result read`);
  - `raw`: данные без обёртки и шапок (путь в `sdk path` и `config path`, версия в `version`, текст или байты файла в `files read`, текст лога/XML/кода). `help`, `guide` и `completion` без `--json` печатают текст.
- `wtctl exec --json-result` кодирует `RESULT` на сервере через `EncodeJson(RESULT)`, проверяет код на ES6 до отправки с точными номерами строк, при превышении `outputLimitBytes` сам дочитывает результат и возвращает в `data.result` разобранный JSON с сохранением типов `number`, `boolean` и `null` (64-битные ID всё равно возвращай строкой: `doc.DocID + ''`).
- Код выхода: 0 — успех, 1 — операция не выполнена, 2 — неверные аргументы команды, 3 — ответ не поместился и сохранён локально: `result read`, `result export` или `--output`.
- `--output ФАЙЛ` сохраняет полный ответ в выбранном формате (для `json`, `jsonl`, `csv`, `tsv`, а также `files read` и `logs read` в `raw` — потоково без предела 8 МиБ). В JSON-режиме в stdout остаётся короткая сводка (у записи в ней `id` и `mutationOutcome`), а при отказе код выхода 1, в сводке есть `error`, и в файле — полный ответ с `"ok":false`. В остальных форматах сводка идёт в stderr (или в stdout, если перенаправлены оба потока; `-q` скрывает), а при отказе файл не создаётся (кроме `check` и `run`). Ошибка аргументов (код 2) и ошибка настроек подключения (код 1) печатаются в stderr без создания файла, а файл от прошлого запуска остаётся как был. Сначала проверяй код выхода.
- В PowerShell 7 `ConvertFrom-Json` делает из даты `DateTime`, и `Export-Csv` пишет её в формате культуры. Запись сервера (`2019-09-16T00:00:00`) возвращает `.ToString('s')`.
- Без явного `--output-limit-bytes`, `WTCTL_OUTPUT_LIMIT_BYTES` или настройки в файле предел по умолчанию составляет 256 КиБ в читаемом выводе терминала и при слежении за логами, и 24 КиБ в остальных режимах и при перенаправлении. Без `--output` ответ больше предела обрезается: `meta.truncated` и `meta.resultId`, в `data.preview` — начало, код выхода 3. Операция при этом выполнена: запись или код не повторяй. Дочитать: `wtctl result read ID` (список ответа читается по элементам) или `wtctl result export ID --to ФАЙЛ` (`--format jsonl` — по строке на элемент списка; `--format text` — текст лога или файла). Страница короче запрошенной помечена `cutBySize`.

## Несколько операций одним вызовом

`wtctl run --input-file batch.json`:

```json
{
  "steps": [
    { "id": "runtime.query", "as": "found", "args": { "catalog": "groups", "fields": ["id", "name"], "limit": 1 } },
    { "id": "objects.get", "args": { "id": { "$ref": "found.data.items.0.id" }, "fields": ["name"] } }
  ]
}
```

- `id` — ID операции. ID основных операций: `runtime.query`, `objects.get`, `objects.create`, `objects.patch`, `objects.delete`, `schema.get`, `schema.types`, `execute.script`, `rpc.call`; остальные показывает `wtctl api list`.
- `as` даёт шагу имя: латинские буквы, цифры и `_`, первой не цифра. `{"$ref":"имя.data.путь"}` подставляет значение из ответа этого шага; элемент массива — по номеру (`items.0.id`).
- Ответ: `results` — ответы шагов по порядку (у шага с именем оно повторено в `as`), `completed` — сколько шагов выполнено.
- Это не транзакция: первый отказ останавливает остальные шаги, выполненные не откатываются. `stopOnError:false` выполняет все шаги.
- Если отказал хоть один шаг, ответ всего вызова — `BATCH_FAILED`, а ответы шагов остаются в `data.results`. Какие шаги отказали, сказано в `error.details.failed`. Большой ответ пакета сохраняется: шаги читает `hcm_result_read` по `meta.resultId`.
- Права проверяются для каждого шага.

В MCP тот же вызов идёт через инструмент по самому сильному шагу: только чтение — `hcm_api_read {operationId:"runtime.batch", args:{steps:[…]}}`, есть запись на сервер или сохранение на диск (`files.read` с `file`, `results.export`) — `hcm_api_write`, есть код или вызов функции — `hcm_api_execute`. При ошибке выбора ответ называет нужный инструмент.

## SDK

SDK нужен, когда задачу удобнее решить скриптом: цикл по сотням объектов, своя обработка данных. Скрипт на JavaScript (Node.js 20.11.1 или новее):

```javascript
// script.mjs
import { loadConfig, withHcmClient } from "wtctl";

await withHcmClient(loadConfig(), async (client) => {
  const rows = client.queryRows({
    catalog: "collaborators",
    where: { is_dismiss: false },
    fields: ["id", "fullname"],
  });
  for await (const row of rows) console.log(row.id, row.fullname);
});
```

Так пишут в проекте, где пакет установлен. Без установки путь и `file://` URL точки входа отдают `wtctl sdk path --json` (или `wtctl sdk path --format raw` / `wtctl version --json`) и раздел «На этом компьютере» в конце этой темы — в скрипте можно сразу сделать `import(url)`. `loadConfig()` без аргументов берёт то же подключение, что и команда.

- `withHcmClient(config, action, options?)` и `client.use(action, options?)` открывают подключение и закрывают его после функции. Если основная операция прошла успешно, а `close()` не удался (ошибка, отличная от HTTP 401), по умолчанию бросается `HcmCleanupError` с результатом операции в `error.value`. Чтобы не прерывать успешную операцию, передай `{ onCleanupError(err, value) { … } }`; если отказали и операция, и закрытие, бросается ошибка операции, а ошибку закрытия вернёт `getCleanupError(error)`.
- Каждый метод возвращает тот же ответ `{ok, data, meta}` или `{ok:false, error}`. `unwrap` достаёт `data` или бросает `HcmOperationError` с полями `code`, `hint`, `mutationOutcome` (подсказки ошибок SDK называют методы `HcmClient` и функции пакета). Любой метод вызова `HcmClient` принимает последним необязательным аргументом `{ signal }` (`AbortSignal`) для отмены долгого запроса или серии запросов.
- Методы: `status`, `check`, `serverInfo`, `heartbeat`, `types`, `schema`, `query`, `queryRows`, `get`, `getMany`, `create`, `patch`, `delete`, `execute`, `executeJson`, `runAgent`, `agentStatus`, `cancelAgent`, `rpc`, `listRpc`, `describeRpc`, `batch`, `listLogs`, `searchLogs`, `searchLogEvents`, `readLog`, `followLog`, `readFile`, `fileExists`, `listFiles`, `writeFile`, `deleteFile`, `uploadFile`, `readAllResult`, `readResult`, `exportResult`. Любая операция по ID: `client.call("native.lds.loadDoc", { url })`. Для перевода 64-битных ID без потери разрядов есть функции `toDecimalId(id)` и `toHexId(id)`.
- Аргументы методов те же, что у инструментов MCP:
  - `client.create({ type, data, preview: true })` проверяет форму, поля и базу без выделения ID и записи (эффект `read`);
  - `client.patch({ id, patch: { name: "…" }, patchFiles: { comment: "file.txt" }, preview: true })` (перегрузка типа для `preview: true` возвращает `PatchPreviewData`; `patchFiles` подставляет локальные UTF-8 файлы);
  - `client.delete({ id, permanent: true, ignoreMissing: true })` не считает ошибкой отсутствие объекта до удаления (`{ missing: true, id, mutationOutcome: "not_sent" }`); пакетное удаление до 100 объектов — `client.delete({ ids, permanent: true })` (при обрыве связи возвращает `DELETE_PARTIAL_FAILED` с `details.deletedIds`);
  - несколько объектов за один вызов читает отдельный метод `client.getMany({ ids, fields })`, а не `get`;
  - код принимается строкой или объектом `{ code, params }`: `client.execute("RESULT = [PARAMS.n];", { n: 1 })`. Чтобы получить разобранный JSON с сохранением типов `number`, `boolean` и `null` без ручного `EncodeJson` / `JSON.parse`, используй `client.executeJson<T>(code, params)` (64-битные ID всё равно возвращай строкой: `doc.DocID + ''`; проверка ES6 до отправки и прозрачное дочитывание больших ответов уже встроены);
  - запустить агента сервера в отдельном потоке и дождаться завершения: `client.runAgent({ id })` (в фоне — `{ id, wait: false }`, проверка — `client.agentStatus({ threadId, wait: true })`, остановка — `client.cancelAgent({ threadId })`);
  - запрос XQuery — тот же `query`: `client.query({ query: "for $e in … return $e", fields: ["id"] })`.
- `queryRows` принимает те же аргументы, что `query`, и сам листает страницы; страницу больше `outputLimitBytes`, сохранившуюся на диск, дочитывает через `readAllResult`. Страница с `incomplete:true` (запрос отвергнут, а не конец данных) — ошибка `QUERY_INCOMPLETE`. Массив строк — `await Array.fromAsync(client.queryRows(…))` (в Node.js 22+; в Node.js 20 — цикл `for await`).
- `searchLogEvents` листает все страницы `searchLogs` так же, как `queryRows`: принимает короткое имя типа без `.log` (`"xhttp"`), фиксирует выбранный файл и `expectedFingerprint` между страницами и делает ограниченные повторы при `LOG_READ_UNAVAILABLE` (`maxRetries`, `retryDelayMs`).
- Ответ остальных методов больше `outputLimitBytes` (по умолчанию 24 КиБ) сохраняется на диск, и `unwrap` бросает `HcmStoredResultError` (`RESULT_STORED`). В скрипте можно поднять предел до 32 МиБ (`loadConfig({ settings: { outputLimitBytes: 8 * 1024 * 1024 } })`), задавать `fields` или дочитать сохранённый ответ целиком без ручного цикла через `unwrap(await client.readAllResult(resultId))`.
- Права `write` и `execute` заданы в подключении, скрипт их не расширяет.

## Частые ловушки при правке файлов сервера

- **UTF-8 BOM:** `files.read` снимает BOM (`\uFEFF`), а `files.write({ text })` пишет UTF-8 без BOM. Чтобы сохранить BOM или точную последовательность байтов, используй `encoding: "base64"` или `file` / `--to`, см. [files.md](files.md).
- **Кэш форм и библиотек:** после правки файла в папке кода (`wt`, `wtv`, `custom`…) сбрось кэш через `DropFormsCache('x-local://…')` или `DropFormsCache('*')` в `wtctl exec` / `client.execute`.
