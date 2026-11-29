import { readFileSync } from "node:fs";
import { cwd } from "node:process";
import { findRootPath, sourceDirContext } from "@ozibuild/core";

function readJsonFile(filePath) {
  const content = readFileSync(filePath, { encoding: "utf8" });
  return JSON.parse(content);
}

function parseSetting(setting) {
  const sep = setting.indexOf(":");
  if (sep === -1) {
    throw new Error(`Invalid setting '${setting}', expected key:value format`);
  }
  return [setting.slice(0, sep), setting.slice(sep + 1)];
}

/** Applies persisted configuration updates to the root enclosing `dir`. */
export function applyConfig(options, dir = cwd()) {
  const {
    configFile,
    mergeConfigFile,
    sets = [],
    resets = [],
    outdir,
  } = options || {};

  const hasChanges =
    Boolean(configFile) ||
    Boolean(mergeConfigFile) ||
    sets.length > 0 ||
    resets.length > 0 ||
    outdir != null;

  if (!hasChanges) {
    return null;
  }

  const rootPath = findRootPath(dir);
  if (!rootPath) {
    throw new Error(
      `Cannot find root for '${dir}'. Ensure oziroot.{js,mjs,cjs} exists at the root level.`,
    );
  }

  const ctx = sourceDirContext(dir);
  if (configFile) {
    ctx.config.setAll(readJsonFile(configFile));
  }
  if (mergeConfigFile) {
    ctx.config.merge(readJsonFile(mergeConfigFile));
  }
  for (const key of resets) {
    ctx.config.reset(key);
  }
  for (const setting of sets) {
    const [key, value] = parseSetting(setting);
    ctx.config.set(key, value);
  }
  if (outdir != null) {
    ctx.config.set("outdir", String(outdir));
  }
  return ctx;
}
