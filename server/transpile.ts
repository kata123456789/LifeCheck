// Serves the browser's TypeScript (public/ts/*.ts) as JavaScript with no build
// step and no dependencies, using Node's built-in type stripper. Stripping
// replaces types with whitespace, so line and column numbers in browser
// devtools match the .ts source. Results are cached per file modification time.
import { stripTypeScriptTypes } from "node:module";

// stripTypeScriptTypes prints an "experimental" warning on first use. Node
// itself runs this server's .ts files the same way, so keep the log clean.
const emitWarning = process.emitWarning;
process.emitWarning = function (warning: string | Error, ...rest: unknown[]) {
  if (String(warning).includes("stripTypeScriptTypes")) return;
  return (emitWarning as (...a: unknown[]) => void).call(process, warning, ...rest);
} as typeof process.emitWarning;

const cache = new Map<string, { mtimeMs: number; js: string }>();

export function toJavaScript(file: string, source: string, mtimeMs: number): string {
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === mtimeMs) return hit.js;
  const js = stripTypeScriptTypes(source, { mode: "strip" });
  cache.set(file, { mtimeMs, js });
  return js;
}
