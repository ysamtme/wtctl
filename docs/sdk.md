# SDK

SDK предназначен для кода на JavaScript и TypeScript — массовой обработки объектов, собственных утилит, автотестов и переноса данных между серверами. Набор возможностей тот же, что у CLI и MCP-сервера.

## С чего начать

```javascript
import { loadConfig, withHcmClient, unwrap } from "wtctl";

const config = loadConfig();

await withHcmClient(config, async (client) => {
  const page = unwrap(
    await client.query({
      catalog: "collaborators",
      where: { is_dismiss: false },
      fields: ["id", "fullname"],
      limit: 100,
    }),
  );
  for (const row of page.items) console.log(row.id, row.fullname);
});
```

- `loadConfig` читает файл подключений или переменные окружения, см. [configuration.md](configuration.md). Без аргументов берёт то же подключение, что и CLI. `loadConfig({ connection: "prod" })` выбирает подключение по имени, `configPath` — другой файл, `settings` — поля подключения кодом, см. [ниже](#настройки-подключения-кодом).
- `withHcmClient` открывает подключение, вызывает переданную функцию и закрывает подключение — и при успехе, и при ошибке.
- Каждый метод возвращает `{ok, data, meta}` или `{ok:false, error, meta}`. Если сервер отказал, исключения не будет.
- `unwrap` достаёт `data`. При `ok:false` он бросает `HcmOperationError` с полями `code`, `message`, `hint`, `details`, `mutationOutcome`.

Подключить SDK к своему коду можно двумя способами:

- установить пакет в проект командой `npm install wtctl`, после чего импортировать его как `wtctl` (сторонних зависимостей пакет не тянет);
- импортировать напрямую из файла `import { … } from "file:///…/dist/index.js"` (путь и `file://` URL выдают `wtctl sdk path --json`, `wtctl sdk path --format raw` и поле `data.sdk` в `wtctl version --json`, а также `wtctl guide cli-sdk` в разделе «На этом компьютере»).

## Настройки подключения кодом

Объект `settings` принимает поля подключения из [файла подключений](configuration.md#файл-подключений), кроме `usernameEnv` и `passwordEnv`. Значения проверяются по тем же правилам и имеют приоритет над файлом и переменными окружения:

```javascript
const config = loadConfig({ settings: { outputLimitBytes: 8 * 1024 * 1024 } });
```

Адрес, учётные данные и права существующего подключения (из файла или переменных) через `settings` менять нельзя: передача `username`, `password` или `permissions` без `baseUrl` отклоняется с `INVALID_CONFIG`.

Если в `settings` указан `baseUrl`, создаётся полностью автономное подключение. Файл подключений не читается (даже если задан `WTCTL_CONFIG`), а переменные окружения для адреса, учётных данных и прав игнорируются. Логин, пароль и `permissions` задаются прямо в `settings` (права по умолчанию выключены), а имя подключения берётся из `connection` (иначе `default`). Совместная передача `settings` с `baseUrl` и `configPath` отклоняется с `INVALID_CONFIG`.

```javascript
const config = loadConfig({
  settings: { baseUrl: "http://localhost:8088", username: "admin", password: process.env.HCM_PASSWORD },
});
```

## Методы

| Задача | Метод |
| --- | --- |
| Состояние и проверка | `status()`, `check()`, `serverInfo()`, `heartbeat()` |
| Типы и поля | `types({search})`, `schema({type, search, path, deep, origin, kind})` |
| Поиск | `query({catalog, where, fields, order, limit, startPosition})`, `query({query: "текст XQuery", fields})`, все строки — `queryRows(…)` |
| Объект | `get({id, fields})`, `getMany({ids, fields})`, `create({type, data, preview})`, `patch({id, patch, patchFiles, remove, preview, resave, expectedFingerprint})`, `delete({id, permanent: true, ignoreMissing})`, пакетно `delete({ids, permanent: true})` |
| Код и функции | `execute(code, params)`, `executeJson(code, params)`, `runAgent({id, objectId, objectIds, wait, waitTimeoutMs, allowConcurrent})`, `agentStatus({id, threadId, status, limit, wait, waitTimeoutMs})`, `cancelAgent({threadId, roleUID})`, `rpc({library, method, arguments})`, `listRpc({query})`, `describeRpc("библиотека.функция", {source: true})` |
| Логи | `listLogs()`, `searchLogs({file, text, level})`, все события — `searchLogEvents(…)`, `readLog({file})`, `followLog({file, cursor})` |
| Файлы | `fileExists({url})`, `readFile({url})`, на диск — `readFile({url, file, overwrite})`, `listFiles({url})`, `writeFile({url, text | base64 | file})`, `deleteFile({url})`, `uploadFile({filename, data})` |
| Несколько операций | `batch({steps})` |
| Большой результат | `readAllResult(resultId)`, `readResult({resultId, offset, limit})`, `exportResult({resultId, path, format})` |
| Любая операция по ID | `call("native.lds.loadDoc", {url})` |

Любой метод вызова `HcmClient` принимает последним необязательным аргументом `{ signal }` (`AbortSignal`) для отмены долгого запроса или серии запросов. Подсказки ошибок SDK называют методы `HcmClient` и функции пакета (`describeHcmOperation`, `listHcmOperations`, `client.schema`, `client.get` и другие).

Аргументы и ответы такие же, как у инструментов MCP; каждый метод с аргументами и полями ответа описан в [справочнике SDK](sdk-reference.md). Инструкции по работе с инструментарием описаны во встроенном гайде, его темы перечислены в [README.md](../README.md#документация).

Список операций для `call` возвращает `client.listOperations({query})`, аргументы одной операции — `client.describe(id)`. Без подключения к серверу то же делают `listHcmOperations()` и `describeHcmOperation(id)`.

## Все строки запроса

```javascript
const rows = client.queryRows({ catalog: "collaborators", fields: ["id", "fullname"], order: ["id"], limit: 500 });
for await (const row of rows) handle(row);
```

`queryRows` принимает те же аргументы, что `query`, и сам листает страницы: `limit` — размер страницы, а не число строк. Запрос XQuery перебирается так же: `client.queryRows({ query: "for $e in … return $e", fields: ["id"] })`. Все строки массивом — `await Array.fromAsync(client.queryRows(…))` (в Node.js 22+; в Node.js 20 — цикл `for await`).

- Страница с `incomplete: true` — это не конец данных, а запрос, который отвергла база данных. `queryRows` выдаёт её строки, затем бросает `HcmOperationError` с кодом `QUERY_INCOMPLETE` и подсказкой сервера.
- Страница больше `outputLimitBytes` сохраняется на диск, и `queryRows` дочитывает её через `readAllResult` (поднятие `outputLimitBytes` и выбор `fields` ускоряют обход, см. [большие ответы](#большие-ответы)). Если сохранённый результат недоступен, бросается `HcmStoredResultError`.
- Страницы не дают снимка: если данные меняются во время чтения, строка может повториться или потеряться.

Одна страница — `query`: `nextStartPosition` в её ответе приходит, пока строки не кончились, и передаётся в `startPosition` следующего вызова.

## События лога

```javascript
for await (const event of client.searchLogEvents({ file: "xhttp", level: "error" })) {
  console.log(event.time, event.level, event.text);
}
```

`searchLogEvents` листает страницы `searchLogs` по аналогии с `queryRows`: принимает короткое имя типа лога без `.log` (`"xhttp"`), фиксирует выбранный файл и `expectedFingerprint` между страницами и повторяет чтение при `LOG_READ_UNAVAILABLE` (настраивается полями `maxRetries` и `retryDelayMs`). Если файл изменился между страницами, бросается `HcmOperationError` с кодом `LOG_CHANGED`.

## Значения

- Логические значения в строке каталога и в документе — строки `"1"` и `"0"`. Строка `"0"` в JavaScript — истина, поэтому сравнивать нужно со строкой: `row.is_dismiss === "1"`. В условиях `where` и в правке пишут `true` и `false`.
- Числа — тоже строки: `"5"`.
- Чтобы получить из кода на сервере числа, `boolean` и `null` без ручного `EncodeJson` и `JSON.parse`, используется `executeJson<T>(code, params)`: клиент проверяет код на ES6 до отправки, сохраняет точные номера строк кода пользователя в ошибках, при превышении `outputLimitBytes` сам дочитывает результат и возвращает `{ result, executionId }`. Большие 64-битные ID и здесь нужно возвращать строкой (`doc.DocID + ''`), так как `JSON.parse` округляет целые числа больше `2^53 − 1`.
- ID — строка. Код на сервере (`execute`) отдаёт ID в десятичной записи: `"7336568271880514489"` — тот же объект, что `"0x65D0B9F8F3D6EBB9"`. Методы принимают его как есть; для перевода в обе стороны без потери разрядов служат `toDecimalId(id)` и `toHexId(id)`. В `Number` ID превращать нельзя.
- Повторяемый элемент — всегда список, даже из одного элемента: `doc.collaborators.collaborator` — массив.
- Даты — местное время сервера без смещения: `"2026-10-02T16:42:00"`.

## Большие ответы

Ответ больше `outputLimitBytes` (по умолчанию 24 КБ) клиент сохраняет на диск, см. [configuration.md](configuration.md#сохранённые-результаты). `unwrap` в этом случае бросает `HcmStoredResultError` с полем `resultId` — чтобы усечённый фрагмент нельзя было случайно принять за полные данные. Дальше есть три варианта:

- увеличить предел через `loadConfig({ settings: { outputLimitBytes: 8 * 1024 * 1024 } })` (максимум — 32 МБ);
- дочитать сохранённый ответ целиком без ручного цикла через `unwrap(await client.readAllResult(resultId))` — список, текст и объект возвращаются в том же виде, в каком их отдала бы исходная операция без усечения;
- читать сохранённый ответ частями через `client.readResult({ resultId, offset, limit })`:
  - сохранённый текст (лог, файл) приходит текстом; `exportResult({ resultId, path, format: "text" })` записывает его в файл как есть;
  - список (`items`, `types`, `fields`, шаги пакета) читается по элементам: они лежат в `items` страницы, имя списка — в `list`, а `cutBySize` означает, что страница вышла короче запрошенной;
  - `exportResult({ resultId, path, format: "jsonl" })` записывает список в файл по строке на элемент.

Большие выборки читаются через `queryRows` и с `fields`.

## Запись

```javascript
const preview = unwrap(await client.patch({ id, patch: { name: "Отдел продаж" }, preview: true }));
console.log(preview.changes);

const saved = unwrap(
  await client.patch({ id, patch: { name: "Отдел продаж" }, expectedFingerprint: preview.fingerprint }),
);
```

Перегрузки типа `client.create` различают предпросмотр (`preview: true` → `CreatePreviewData`, право `write` не требуется) и создание (`CreatedObjectData`), а `client.patch` — предпросмотр (`preview: true` → `PatchPreviewData`) и правку (`PatchedObjectData | PatchPreviewData`, поскольку правка без изменений возвращает `noop: true`). Для записи крупных строковых полей из локальных файлов UTF-8 в `client.patch` предусмотрен аргумент `patchFiles: { путь: файл }` (работает и с `preview: true`).

`expectedFingerprint` страхует от чужой правки между чтением и записью: если объект за это время изменился, вернётся `CONFLICT`.

Для идемпотентного удаления в `client.delete` есть опция `ignoreMissing: true`: если объекта нет на сервере при чтении до удаления, метод возвращает `{ missing: true, id, mutationOutcome: "not_sent" }` без ошибки (ошибки входа, сети, прав и неверных аргументов по-прежнему возвращаются как ошибка). Пакетное удаление `client.delete({ ids, permanent: true })` (до 100 ID) возвращает `BatchDeletedObjectsData`, а при обрыве связи после удаления хотя бы одного объекта — ошибку `DELETE_PARTIAL_FAILED` с уже удалёнными ID в `details.deletedIds`.

Если запись не удалась, исход — в `error.mutationOutcome`:

```javascript
try {
  unwrap(await client.create({ type: "group", data: { code: "sales", name: "Отдел продаж" } }));
} catch (error) {
  if (error.mutationOutcome === "indeterminate") {
    // Запрос ушёл, исход неизвестен: сначала найти объект, повторять нельзя.
  }
  throw error;
}
```

Права `write` и `execute` заданы в подключении. Из кода их не расширить.

## Закрытие подключения

`withHcmClient` закрывает подключение сам. Клиент, созданный через `new HcmClient(config)`, закрывается вручную: `await client.close()` в `finally` (или через `client.use(action)`).

- Если основная операция завершилась успешно, а `close()` не удался (сбой, отличный от HTTP 401, который клиент пропускает), по умолчанию бросается `HcmCleanupError` с результатом в `error.value`. Чтобы не прерывать успешную операцию, можно передать `{ onCleanupError }`:

```javascript
const result = await withHcmClient(
  config,
  async (client) => unwrap(await client.status()),
  {
    onCleanupError(error) {
      console.error("Закрытие подключения не удалось:", error.code);
    },
  },
);
```

- Если ошибкой закончились и операция, и закрытие, `onCleanupError` не вызывается: бросается ошибка операции, а ошибку закрытия вернёт `getCleanupError(error)`.

## Что экспортирует пакет

У каждого имени в типах пакета есть описание, его показывает подсказка редактора и в JavaScript, и в TypeScript.

- `HcmClient` — клиент по подключению из `loadConfig`, методы перечислены [выше](#методы).
- `withHcmClient(config, action, options?)` — создаёт клиент, вызывает `action` и закрывает подключение.
- `loadConfig(options)` — подключение из файла подключений, переменных окружения или `settings`.
- `unwrap(result)` — возвращает `data` из ответа; при ошибке или усечении бросает `HcmOperationError` или `HcmStoredResultError`.
- `toDecimalId(id)` и `toHexId(id)` — перевод 64-битных ID объектов между `0x…` и десятичной записью без потери точности.
- `getCleanupError(error)` — ошибка закрытия подключения, если оно не закрылось после ошибки операции.
- `HcmError` — ошибка клиента с `code`, `message`, `hint`, `details`, `mutationOutcome`; её бросает `loadConfig`, от неё наследуют остальные.
- `HcmOperationError` — ошибка операции из `unwrap`; ответ целиком — в `result`.
- `HcmStoredResultError` — ответ сохранён локально, ID — в `resultId`.
- `HcmCleanupError` — операция выполнена, но подключение не закрылось; её результат — в `value`.
- `listHcmOperations(filter)` и `describeHcmOperation(id)` — список операций и описание одной без подключения к серверу.

Аргументы, поля ответа и описание каждого метода, функции и типа — в [справочнике SDK](sdk-reference.md). Тип строки или документа задаёт параметр-тип метода:

```typescript
interface Person { id: string; fullname: string }
const page = unwrap(await client.query<Person>({ catalog: "collaborators", fields: ["id", "fullname"] }));
```

## Вызовы протокола напрямую

Точки входа пакета `wtctl/native` и `wtctl/protocol` вызывают сервер напрямую, без проверок и защитных механизмов клиента. Они предназначены для разработки самого `wtctl`; для прикладного кода следует использовать `HcmClient`.
