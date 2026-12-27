# Ошибки

Ошибка приходит так:

```json
{ "ok": false, "error": { "code": "UNKNOWN_FIELD", "message": "…", "hint": "…", "details": { "fields": ["…"] }, "mutationOutcome": "not_sent" } }
```

Сначала читай `hint`: там сказано, что делать. `details` и `mutationOutcome` есть не у каждой ошибки. `mutationOutcome` есть у операций записи и выполнения кода; у запроса XQuery, который сервер отверг, его нет — такой запрос ничего не менял:

| Значение | Что значит | Что делать |
| --- | --- | --- |
| `not_sent` | запрос на сервер не ушёл | исправить и повторить можно |
| `confirmed` | запись прошла и проверена | повторять не нужно |
| `indeterminate` | подтверждения нет: ответа не было, перечитанный объект не совпал с запросом или перечитать его не удалось. При `READ_BACK_MISMATCH` запись дошла, что не совпало — в `details` | прочитать объект и только потом решать, повторять ли |

## Запреты

| Код | Что делать |
| --- | --- |
| `WRITE_DISABLED`, `EXECUTE_DISABLED` | подключению не дано это право. Остановиться и сказать пользователю; другой способ сделать то же самое не искать |
| `PLATFORM_AUTH`, `PLATFORM_PERMISSION` | сервер не принял логин или не дал доступ. Сказать пользователю. Сессию, которую сервер закрыл за время простоя, клиент открывает заново сам: эта ошибка значит отказ в самом входе |

## Отказ сервера

`PLATFORM_SOAP-FAULT` или `PLATFORM_HTTP` с `details.status: 500` — сервер отказал и причину в ответе не назвал. Обычную причину подсказывает `hint`. Строка об отказе бывает в логе: `hcm_logs_follow {file:"xhttp"}`, см. [logs.md](logs.md). Она может быть короткой («Элемент не найден»), а после ошибки в тексте запроса её может не быть вовсе.

Частые причины: объекта с таким ID нет; файла по адресу нет; ошибка в тексте XQuery; имени каталога нет на сервере.

`PLATFORM_HTTP` без статуса (или HTTP `502`/`503`/`504`) или `PLATFORM_PROTOCOL` — нет связи с сервером (сеть, VPN, сервер остановлен) или ответ не разобран. Не повторяй серию вызовов вслепую: проверь `hcm_status` (затем при необходимости `hcm_check`); если связи нет, остановись и сообщи пользователю.

## Неверный вызов

| Код | Что делать |
| --- | --- |
| `mcp.invalid_arguments` | аргументы не подходят инструменту MCP; какие — в `details.validation` |
| `mcp.effect_mismatch` | операция вызвана не тем инструментом из `hcm_api_read`, `_write`, `_execute`: нужный назван в `hint` |
| `cli.invalid_input` | неверные аргументы команды: `wtctl help КОМАНДА` |
| `INVALID_ARGUMENT` | в `message` назван аргумент. Сверить с описанием инструмента или `hcm_api_describe` |
| `INVALID_IDENTIFIER`, `DUPLICATE_STEP` | имя каталога, поля или шага пакета (`as`): латинские буквы, цифры и `_`, первой не цифра; имена шагов не повторяются |
| `UNKNOWN_TYPE`, `UNKNOWN_CATALOG` | взять имя из `hcm_types` |
| `UNKNOWN_CATALOG_FIELD` | поля нет в каталоге: взять поле с `query:true` из `hcm_schema` или читать документ через `hcm_object_get` |
| `UNKNOWN_OPERATION`, `UNKNOWN_TOPIC` | взять ID из `hcm_api_list` |
| `UNKNOWN_RPC_TARGET` | такой функции или библиотеки на сервере нет: в `hint` — похожие имена; искать через `rpc.list` с `query` и `all:true` |
| `RPC_SERVER_ONLY` | функция вызывается только из кода на сервере: `hcm_script`, см. [scripts.md](scripts.md) |
| `RPC_CATALOG_UNAVAILABLE` | список функций библиотек сервера не получен: проверить подключение через `hcm_check` или повторить позже |
| `INVALID_FILTER_OPERATOR`, `INVALID_FILTER_VALUE` | см. [queries.md](queries.md) |
| `INVALID_PATCH_PATH`, `PATCH_PATH_MISSING`, `PATCH_INDEX_MISSING`, `AMBIGUOUS_PATCH` | путь в `patch` или `remove` неверен, см. [objects.md](objects.md) |
| `INVALID_RPC_ARGUMENT` | аргумент функции задан неверно, см. [scripts.md](scripts.md) |

## Запись

| Код | Что случилось | Что делать |
| --- | --- | --- |
| `CONFLICT` | объект изменился после чтения; ничего не записано | прочитать заново и повторить |
| `UNKNOWN_FIELD` | у типа нет поля с таким именем; ничего не записано | взять имя из `hint` или из `hcm_schema` |
| `READ_BACK_MISMATCH` | документ сохранён, но поля из `details.fields` не приняли значение; что не совпало — в `details.differences`. У `files.write` — файл на сервере после записи отличается от отправленного | проверить поля в `hcm_schema`, прочитать объект; заново не создавать. При удалении — объект остался в каталоге, см. [objects.md](objects.md). При записи файла — см. `hint` |
| `IMMUTABLE_ID` | попытка изменить `id` | ID не меняется |
| `TYPE_MISMATCH` | объект другого типа, чем указан | настоящий тип — в `details.actualType`; проверить `type` и ID |
| `TARGET_MISMATCH` | `id` и `url` — разных объектов, или сверить их нечем: в документе нет ID, и адрес его не называет | передать `id` и `url` одного объекта или что-то одно |
| `DELETE_MODE_REQUIRED` | удаление без `permanent:true`; в MCP это `mcp.invalid_arguments` с `permanent` в `details.validation` | добавить `permanent:true`: корзины нет |
| `DELETE_PARTIAL_FAILED` | пакетное удаление `ids` прервалось после удаления части объектов | уже удалённые ID — в `details.deletedIds`, проблемный — в `details.failedId`; не повторять уже удалённые, проверить `failedId` на сервере |
| `BATCH_FAILED` | шаг пакета не выполнен | номера и коды отказавших шагов — в `error.details.failed`, ответы всех шагов — в `data.results` (большой ответ сохранён, его читает `hcm_result_read`); выполненные шаги не откатываются |

## Код и запросы

| Код | Что делать |
| --- | --- |
| `SCRIPT_FAILED` | текст ошибки кода — в `details.scriptError`, см. [scripts.md](scripts.md) |
| `SCRIPT_RESPONSE` | код не присвоил `RESULT` массив или вернул то, что не передаётся (документ, структуру) |
| `AGENT_WAIT_TIMEOUT` | агент сервера не завершился за `waitTimeoutMs` и продолжает работу (`details.threadId`; у `agents.run` исход `confirmed`, повторять запуск не нужно): проверить через `agents.status` или остановить через `agents.cancel` |
| `AGENT_STATUS_FAILED` | агент сервера запущен (`confirmed`, `details.threadId`), но опрос списка запусков сорвался: повторять запуск не нужно, проверить через `agents.status` |
| `AGENT_NOT_RUNNING` | работающего агента с этим `threadId` нет (`not_sent`): проверить список запусков через `agents.status` |
| `QUERY_REPRESENTATION` | запрос XQuery вернул не строки каталога: закончить на `return $e` |

## Файлы

| Код | Что делать |
| --- | --- |
| `UPLOAD_REFUSED` | политика загрузки сервера отклонила имя, тип или размер файла: сообщить пользователю; для записи по конкретному адресу (не штатной загрузки) используется `files.write`, см. [files.md](files.md) |
| `FILE_IS_DOCUMENT` | адрес указывает на документ объекта: править через `hcm_object_patch` или `native.lds.putDoc`, удалять через `hcm_object_delete` |
| `FOLDER_NOT_WRITABLE` | папка вне списков `dataFolders` и `codeFolders` сервера: допустимые папки названы в `hint` |
| `FILE_NOT_DELETABLE` | файл или папка остались на диске сервера в папке в базе данных (`wt_data`, `trash`): по адресу сервер их не удаляет; проверить `files.read`, см. [files.md](files.md) |
| `FILE_TOO_LARGE` | файл больше `maxResponseBytes` подключения: сохранить на диск через `files.read` с `file` |

## Логи и результаты

| Код | Что делать |
| --- | --- |
| `LOG_READ_UNAVAILABLE` | сервер не отдал этот файл и со второй попытки: повторить через десять секунд или взять лог за прошлую дату |
| `LOG_NOT_FOUND` | взять имя файла из `hcm_logs_list` |
| `LOG_CHANGED` | лог дописан между страницами: начать заново |
| `LOG_TOO_LARGE` | файл целиком не помещается в предел чтения подключения (зависит от `maxResponseBytes`): читать конец через `tailBytes` или увеличить `maxResponseBytes` |
| `INVALID_LOG_CURSOR` | начать `hcm_logs_follow` без `cursor` |
| `RESULT_NOT_FOUND`, `INVALID_RESULT_ID` | сохранённого результата с таким ID нет: взять `meta.resultId` из ответа или повторить исходный вызов |
| `INVALID_RESULT_FORMAT` | у результата нет такого формата: `text` — для текста (лог, файл), `jsonl` — для списка, `json` подходит любому |

`INTERNAL_ERROR` — дефект клиента, а не ошибка в вызове: аргументы не подбирай, сообщи пользователю.

Неизвестный код: действуй по `hint`. Если запись могла пройти (`indeterminate`), сначала проверь состояние на сервере.
