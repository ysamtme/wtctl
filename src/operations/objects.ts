import { HcmError, requiredString } from "../errors.js";
import {
  isMissingLoadError,
  type BatchDeletedObjectError,
  type BatchDeletedObjectsData,
  type DeletedObjectData,
} from "../objects.js";
import {
  boolean,
  fields,
  object,
  operation,
  schema,
  string,
  type EffectFor,
} from "../operation.js";
import { validateDbName } from "../protocol/physical-documents.js";
import { identifier } from "../query.js";
import { WriteOutcome } from "../write-outcome.js";

const previewEffect: EffectFor = (args) => (args.preview === true ? "read" : undefined);
const MISSING_ITEM_HINT =
  "PLATFORM_SOAP-FAULT или PLATFORM_HTTP (HTTP 500) у элемента: обычно объекта с таким ID нет.";
const dbName = { type: "string", description: "База сервера, если объект не в основной базе." };
const target = { id: string, type: string, url: string, dbName };
const idsField = { type: "array", items: string, minItems: 1, maxItems: 100 };

/** Проверяет общие аргументы пакетных objects.get / objects.delete до цикла. */
function batchTarget(args: Record<string, unknown>) {
  const ids = args.ids;
  if (args.id !== undefined || args.url !== undefined)
    throw new HcmError("INVALID_ARGUMENT", "ids: вместе с id или url не задаётся.");
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 100 ||
    ids.some((id) => typeof id !== "string" || !id.length)
  )
    throw new HcmError("INVALID_ARGUMENT", "ids: список от 1 до 100 ID, каждый строкой.");
  const type = args.type === undefined ? undefined : identifier(args.type, "type");
  const db =
    args.dbName === undefined
      ? undefined
      : validateDbName(requiredString(args.dbName, "dbName"), "dbName");
  return {
    ids: ids as string[],
    common: {
      ...(type === undefined ? {} : { type }),
      ...(db === undefined ? {} : { dbName: db }),
    },
  };
}

export const objectOperations = [
  operation({
    id: "objects.get",
    effect: "read",
    description:
      "Прочитать документ объекта по id или url; несколько объектов — ids (до 100), ответ — items, у непрочитанного в элементе error. fields — поля верхнего уровня. Повторяющийся элемент приходит списком и при одном значении. Из запрошенных полей: emptyFields — без значения (в data.data не попадают), fromCatalog — вычисляемые поля строки каталога, unknownFields — которых у типа нет.",
    inputSchema: schema({ ...target, fields, ids: idsField }),
    usualCause:
      "объекта с таким ID или адресом нет; ID строки каталога без своего типа объекта — не ID документа",
    run: async (context, args) => {
      if (args.ids === undefined) return context.objects.get(args);
      const { ids, common } = batchTarget(args);
      const items: unknown[] = [];
      let failed = 0;
      for (const id of ids) {
        try {
          items.push(await context.objects.get({ ...common, fields: args.fields, id }));
        } catch (error) {
          const refusal = context.pipeline.failure("objects.get", error).error!;
          // Сервер, который не отвечает или отклоняет вход, — это не про один объект.
          if (refusal.code.startsWith("PLATFORM_") && !isMissingLoadError(error)) throw error;
          failed++;
          items.push({ id, error: { code: refusal.code, message: refusal.message } });
        }
      }
      return {
        items,
        total: items.length,
        ...(failed ? { failed, hint: MISSING_ITEM_HINT } : {}),
      };
    },
  }),
  operation({
    id: "objects.create",
    effect: "write",
    effectFor: previewEffect,
    description:
      "Создать объект типа type с полями data. ID выдаёт сервер; после записи объект перечитывается и сверяется с запросом. preview:true проверяет поля, форму и базу без выделения ID и записи (эффект read). Обработчики, которые админка выполняет при создании, не запускаются.",
    inputSchema: schema({ type: string, data: object, dbName, formUrl: string, preview: boolean }, [
      "type",
      "data",
    ]),
    usualCause: "значение, которое тип объекта не принимает",
    run: (context, args, call) => context.objects.create(args, call.outcome),
  }),
  operation({
    id: "objects.patch",
    effect: "write",
    effectFor: previewEffect,
    description:
      "Изменить поля объекта, сохранив остальное содержимое документа. patch — {путь: значение} или список {op:'set'|'remove', path, value}; patchFiles — {путь: локальный_файл_UTF-8}; remove — пути, которые удалить; путь, которого в документе нет, — отказ, ничего не записано. preview:true ничего не записывает. Правка, которая ничего не меняет, не записывается: в ответе noop:true; resave:true записывает документ и без правок — сервер при сохранении заново заполняет поля, которые берёт из связанных объектов. expectedFingerprint отклоняет запись, если объект изменился после чтения; это сверка перед записью, а не блокировка.",
    inputSchema: schema({
      ...target,
      patch: {},
      patchFiles: {
        type: "object",
        additionalProperties: { type: "string", minLength: 1 },
        description: "Карта «путь поля → путь к локальному файлу UTF-8».",
      },
      remove: { type: "array", items: string },
      expectedFingerprint: string,
      preview: boolean,
      resave: boolean,
    }),
    usualCause: "объекта с таким ID или адресом нет",
    run: (context, args, call) => context.objects.patch(args, call.outcome),
  }),
  operation({
    id: "objects.delete",
    effect: "write",
    description:
      'Удалить документ объекта безвозвратно (или несколько через ids, до 100); permanent:true обязателен. Если у типа один каталог, клиент сам проверяет наличие и исчезновение в нём (иначе verification:"server"); catalog задаёт каталог явно.',
    inputSchema: schema({ ...target, ids: idsField, permanent: boolean, catalog: string }),
    usualCause: "объекта с таким ID или адресом нет",
    run: async (context, args, call): Promise<DeletedObjectData | BatchDeletedObjectsData> => {
      if (args.ids === undefined) return context.objects.delete(args, call.outcome);
      const { ids, common } = batchTarget(args);
      if (args.permanent !== true)
        throw new HcmError(
          "DELETE_MODE_REQUIRED",
          "Объекты удаляются безвозвратно: для этого нужен permanent:true.",
          "Корзины у этой операции нет.",
        );
      const catalog = args.catalog === undefined ? undefined : identifier(args.catalog, "catalog");
      const items: (DeletedObjectData | BatchDeletedObjectError)[] = [];
      const deletedIds: string[] = [];
      let failed = 0;

      for (const id of ids) {
        const itemOutcome = new WriteOutcome();
        try {
          const done = await context.objects.delete(
            { ...common, id, permanent: true, ...(catalog === undefined ? {} : { catalog }) },
            itemOutcome,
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
          const refusal = context.pipeline.failure("objects.delete", error).error!;
          // Сбой после отправки deleteDoc или системный отказ прерывает пакет без потери deletedIds.
          if (
            verdict.sent ||
            (refusal.code.startsWith("PLATFORM_") && !isMissingLoadError(error))
          ) {
            if (!deletedIds.length) throw error;
            throw new HcmError(
              "DELETE_PARTIAL_FAILED",
              `Удаление прервалось на объекте ${id}: уже удалено ${deletedIds.length} из ${ids.length}. ${refusal.message}`,
              `Уже удалённые ID перечислены в details.deletedIds. ${
                verdict.sent
                  ? `Запрос на удаление ${id} уже ушёл: проверить его состояние на сервере перед повтором.`
                  : `Запрос на удаление ${id} не отправлялся.`
              } Повторять удаление уже удалённых объектов не нужно.${refusal.hint ? ` ${refusal.hint}` : ""}`,
              {
                deletedIds,
                failedId: id,
                total: ids.length,
                deleted: deletedIds.length,
                failed,
                causeCode: refusal.code,
                ...(refusal.details?.status === undefined
                  ? {}
                  : { status: refusal.details.status }),
              },
              "indeterminate",
            );
          }
          failed++;
          items.push({ id, error: { code: refusal.code, message: refusal.message } });
        }
      }

      const hasMissing = items.some(
        (item) =>
          "error" in item &&
          (item.error.code === "PLATFORM_SOAP-FAULT" || item.error.code === "PLATFORM_HTTP"),
      );
      return {
        items,
        total: items.length,
        deleted: deletedIds.length,
        failed,
        ...(hasMissing ? { hint: MISSING_ITEM_HINT } : {}),
      };
    },
  }),
] as const;
