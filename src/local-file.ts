import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { constants, copyFile, link, open, rename, stat, unlink } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { HcmError } from "./errors.js";

/** Предел размера локального текстового файла для кода на сервере и patchFiles (16 МиБ). @internal */
export const MAX_LOCAL_TEXT_FILE_BYTES = 16 * 1024 * 1024;

const mcpLocalFileRules = new AsyncLocalStorage<boolean>();
/** Выполняет вызов в контексте правил локальных файлов MCP-сервера (полный путь и коды mcp.*). @internal */
export function withMcpLocalFileRules<T>(run: () => Promise<T>): Promise<T> {
  return mcpLocalFileRules.run(true, run);
}
/** Активен ли контекст правил локальных файлов MCP-сервера. @internal */
export function isMcpLocalFileContext(): boolean {
  return mcpLocalFileRules.getStore() === true;
}

/**
 * Читает локальный файл строго в UTF-8 (снимая BOM) с контролем предела 16 МиБ при чтении.
 * @internal
 */
export async function readLocalUtf8File(
  filePath: string,
  options: {
    readonly mcp?: boolean;
    readonly codeFile?: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  } = {},
): Promise<string> {
  const mcp = options.mcp === true;
  const maxBytes = MAX_LOCAL_TEXT_FILE_BYTES;
  const unreadable = mcp ? "mcp.file_unreadable" : "FILE_UNREADABLE";
  const tooLarge = mcp ? "mcp.file_too_large" : "FILE_TOO_LARGE";
  const suffix = options.codeFile ? " с кодом" : "";
  const fail = (code: string, message: string, hint: string) =>
    new HcmError(code, message, hint, options.details);
  const pathHint = mcp
    ? "Проверь путь: он задаётся полным, файл читается на компьютере, где запущен MCP-сервер."
    : "Проверить путь к файлу на этом компьютере.";
  const fileHint = mcp
    ? `Укажи полный путь к обычному файлу${suffix}.`
    : "Указать путь к обычному файлу.";
  const sizeHint = options.codeFile
    ? "Уменьши файл с кодом или раздели обработку на несколько вызовов."
    : mcp
      ? "Уменьши размер файла (предел 16 МиБ)."
      : "Уменьшить размер файла (предел 16 МиБ).";

  if (filePath.includes("\0"))
    throw fail(unreadable, "В пути к файлу есть нулевой символ.", pathHint);
  if (mcp && !isAbsolute(filePath))
    throw fail(
      unreadable,
      `Путь к файлу${suffix} должен быть полным.`,
      "Задай полный путь к файлу на компьютере, где запущен MCP-сервер.",
    );

  const target = mcp ? filePath : resolve(filePath);
  let bytes: Buffer;
  let handle: FileHandle | undefined;
  try {
    handle = await open(target, "r");
    const info = await handle.stat();
    if (info.isDirectory())
      throw fail(unreadable, `По этому пути папка, а нужен файл${suffix}.`, fileHint);
    if (!info.isFile()) throw fail(unreadable, `По этому пути не файл${suffix}.`, fileHint);
    if (info.size > maxBytes)
      throw fail(tooLarge, `Файл${suffix} превышает предел 16 МиБ.`, sizeHint);
    // Читаем порциями: файл, выросший между stat и чтением, не займёт лишнюю память.
    const chunks: Buffer[] = [];
    let total = 0;
    const scratch = Buffer.allocUnsafe(65536);
    for (;;) {
      const { bytesRead } = await handle.read(scratch, 0, scratch.length, null);
      if (bytesRead === 0) break;
      if ((total += bytesRead) > maxBytes)
        throw fail(tooLarge, `Файл${suffix} превышает предел 16 МиБ.`, sizeHint);
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
    }
    bytes = Buffer.concat(chunks, total);
  } catch (error) {
    if (error instanceof HcmError) throw error;
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") throw fail(unreadable, `Файл${suffix} не найден.`, pathHint);
    if (
      code === "EISDIR" ||
      (code === "EPERM" && (await stat(target).catch(() => undefined))?.isDirectory())
    )
      throw fail(unreadable, `По этому пути папка, а нужен файл${suffix}.`, fileHint);
    if (code === "EACCES" || code === "EPERM")
      throw fail(
        unreadable,
        `Нет прав на чтение файла${suffix}.`,
        mcp
          ? "Проверь права доступа к файлу на компьютере, где запущен MCP-сервер."
          : "Проверить права доступа к файлу на этом компьютере.",
      );
    throw fail(unreadable, `Файл${suffix} не прочитан.`, pathHint);
  } finally {
    await handle?.close().catch(() => undefined);
  }
  try {
    // BOM снимается по умолчанию (ignoreBOM: false), неверный UTF-8 — отказ, а не U+FFFD.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw fail(
      unreadable,
      `Файл${suffix} должен быть текстом UTF-8.`,
      mcp
        ? "Сохрани файл в кодировке UTF-8 и повтори."
        : "Сохранить файл в кодировке UTF-8 и повторить.",
    );
  }
}

/**
 * Файл на этом компьютере: fill пишет содержимое во временный файл рядом, и под своим именем файл
 * появляется только целиком. Путь проверяется до fill, поэтому отказ приходит раньше содержимого.
 * argument — имя аргумента с путём в тексте отказа.
 * @internal
 */
export async function saveLocalFile(
  path: string,
  overwrite: boolean,
  fill: (file: FileHandle) => Promise<void>,
  argument = "path",
): Promise<number> {
  if (path.includes("\0"))
    throw new HcmError("INVALID_ARGUMENT", `${argument}: в пути есть нулевой символ.`);
  const target = resolve(path);
  const existing = await stat(target).catch(() => undefined);
  if (existing?.isDirectory())
    throw new HcmError(
      "INVALID_ARGUMENT",
      `${argument}: по этому пути папка, а нужен путь к файлу.`,
      "К пути нужно добавить имя файла.",
    );
  if (existing && !overwrite) throw fileExists();
  const local = (error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw fileExists();
    if (error.code === "ENOENT")
      throw new HcmError(
        "FOLDER_NOT_FOUND",
        "Папки для файла нет.",
        "Сначала нужно создать папку.",
      );
    throw saveFailed(error);
  };
  const temporary = `${target}.${randomUUID()}.tmp`;
  let file: FileHandle | undefined = await open(temporary, "wx", 0o600).catch(local);
  try {
    // Отказ диска — не дефект клиента; ошибки сервера проходят как есть.
    await fill(file).catch((error: NodeJS.ErrnoException) => {
      throw typeof error?.syscall === "string" ? saveFailed(error) : error;
    });
    await file.close();
    file = undefined;
    const bytes = (await stat(temporary)).size;
    // Эксклюзивная жёсткая ссылка публикует полный файл без гонки, которая есть
    // у переименования без перезаписи.
    if (overwrite) await rename(temporary, target).catch(local);
    else
      await link(temporary, target).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "EEXIST") local(error);
        return copyFile(temporary, target, constants.COPYFILE_EXCL).catch(local); // ФС без жёстких ссылок.
      });
    return bytes;
  } finally {
    await file?.close().catch(() => {});
    await unlink(temporary).catch(() => {});
  }
}

function fileExists(): HcmError {
  return new HcmError(
    "FILE_EXISTS",
    "Файл по этому пути уже есть.",
    "Нужно разрешить замену файла (overwrite) или выбрать другой путь.",
  );
}

function saveFailed(error: NodeJS.ErrnoException): HcmError {
  return new HcmError(
    "FILE_SAVE_FAILED",
    `Не удалось записать файл на этом компьютере${error.code ? ` (${error.code})` : ""}.`,
    "Проверить права на папку и свободное место на диске или выбрать другой путь.",
  );
}
