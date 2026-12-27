import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { LocalInstall } from "../guide.js";

/** Где лежат Node.js этого процесса, файл команды и SDK; undefined, если скрипт не файл. */
export function localInstall(): LocalInstall | undefined {
  const started = process.argv[1];
  if (!started) return undefined;
  let script: string;
  try {
    script = realpathSync(started);
  } catch {
    return undefined;
  }
  const candidates = [
    join(dirname(script), "..", "index.js"),
    ...(script.endsWith(".ts") ? [join(dirname(script), "..", "..", "dist", "index.js")] : []),
  ];
  const sdkPath = candidates.find(existsSync);
  return {
    node: process.execPath,
    script,
    ...(sdkPath !== undefined ? { sdk: pathToFileURL(sdkPath).href } : {}),
  };
}

/** Путь на диске и file:// URL точки входа SDK из сведений о локальной установке. */
export function resolveSdkLocation(
  local: LocalInstall | undefined,
): { readonly path: string; readonly url: string } | undefined {
  if (!local?.sdk) return undefined;
  try {
    return { path: fileURLToPath(local.sdk), url: local.sdk };
  } catch {
    return undefined;
  }
}
