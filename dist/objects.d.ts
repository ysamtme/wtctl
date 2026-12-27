import { type PatchChange } from "./documents.js";
/** Предпросмотр создания объекта: поля, форма и база проверены, объект не создан. */
export interface CreatePreviewData {
    /** Запрошен предпросмотр: ничего не записано и ID не выделялся. */
    readonly preview: true;
    /** Тип объекта. */
    readonly type: string;
    /** Адрес формы типа. */
    readonly formUrl: string;
    /** База сервера, в которую пойдёт запись. */
    readonly dbName: string;
    /** Поля из data, которые сервер заполняет сам при сохранении: записанное значение он, скорее всего, заменит. */
    readonly serverFilled?: string[];
}
/** Запись возвращает сводку, а не копию документа; нужны поля — прочитать объект. */
export interface CreatedObjectData {
    /** ID нового объекта, 0x…. */
    readonly id: string;
    /** Тип объекта. */
    readonly type: string;
    /** Адрес документа. */
    readonly url: string;
    /** Отпечаток записанного документа: expectedFingerprint для правки. */
    readonly fingerprint: string;
    /** ID записи в журнале записей mutations.jsonl. */
    readonly mutationId: string;
    /** Исход записи: подтверждена. */
    readonly mutationOutcome: "confirmed";
}
/** Ничего не записано: запрошен предпросмотр или правка ничего не меняет (noop). */
export interface PatchPreviewData {
    /** Запрошен предпросмотр. */
    readonly preview: boolean;
    /** Правка ничего не меняет, и resave не задан. */
    readonly noop: boolean;
    /** Что изменила бы правка. */
    readonly changes: PatchChange[];
    /** Отпечаток документа сейчас: expectedFingerprint для записи. */
    readonly fingerprint: string;
    /** Поля правки, которые сервер заполняет сам при сохранении: записанное значение он, скорее всего, заменит. */
    readonly serverFilled?: string[];
}
/** Ответ patch, когда правка записана. */
export interface PatchedObjectData {
    /** ID объекта. */
    readonly id?: string;
    /** Тип объекта. */
    readonly type: string;
    /** Адрес документа. */
    readonly url: string;
    /** Отпечаток записанного документа. */
    readonly fingerprint: string;
    /** Что изменено. */
    readonly changes: PatchChange[];
    /** Поля верхнего уровня вне правки, которые сервер сам изменил при сохранении. */
    readonly serverChanged?: string[];
    /** ID записи в журнале записей mutations.jsonl. */
    readonly mutationId: string;
    /** Исход записи: подтверждена. */
    readonly mutationOutcome: "confirmed";
}
/** Ответ delete. */
export interface DeletedObjectData {
    /** ID удалённого объекта. */
    readonly id?: string;
    /** ID записи в журнале записей mutations.jsonl. */
    readonly mutationId: string;
    /** Исход записи: подтверждена. */
    readonly mutationOutcome: "confirmed";
    /** Чем проверено удаление: server — ответом сервера, catalog — объекта больше нет в каталоге. */
    readonly verification: "server" | "catalog";
    /** Каталог, по которому проверено удаление. */
    readonly catalog?: string;
}
/** Ошибка удаления одного объекта в пакетном delete({ ids }). */
export interface BatchDeletedObjectError {
    /** ID объекта, который не удалось удалить. */
    readonly id: string;
    /** Причина отказа. */
    readonly error: {
        /** Код ошибки: PLATFORM_SOAP-FAULT, TYPE_MISMATCH, CATALOG_MISMATCH… */
        readonly code: string;
        /** Что случилось. */
        readonly message: string;
    };
}
/** Ответ пакетного delete({ ids }). */
export interface BatchDeletedObjectsData {
    /** Итог по каждому ID в порядке ids: DeletedObjectData или {id, error}. */
    readonly items: (DeletedObjectData | BatchDeletedObjectError)[];
    /** Сколько ID запрошено. */
    readonly total: number;
    /** Сколько объектов удалено. */
    readonly deleted: number;
    /** Сколько объектов не удалено. */
    readonly failed: number;
    /** Пояснение к неудавшимся элементам. */
    readonly hint?: string;
}
