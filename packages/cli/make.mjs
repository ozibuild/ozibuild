import {
  findAncestorRootPaths,
  findRootScript,
  log,
  resolveDepValue,
  sourceDirContext,
} from "@ozibuild/core";
import { existsSync, lstatSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SCRIPT_NAMEs = ["ozibuild", "oziroot", "ozi-root", "ozi_root"];
const SCRIPT_EXTs = ["mjs", "cjs", "js"];

export function resolveScript(scriptPath) {
  if (!scriptPath) {
    return { error: "No scriptPath specified", script: null };
  }

  if (!existsSync(scriptPath)) {
    return { error: `${scriptPath} not found`, script: null };
  }

  if (lstatSync(scriptPath).isDirectory()) {
    for (const scriptName of SCRIPT_NAMEs) {
      for (const scriptExt of SCRIPT_EXTs) {
        const scriptPathWithName = join(
          scriptPath,
          scriptName + "." + scriptExt,
        );
        if (existsSync(scriptPathWithName)) {
          return { error: null, script: resolve(scriptPathWithName) };
        }
      }
    }
    return { error: `No script found for ${scriptPath}`, script: null };
  }

  return { error: null, script: resolve(scriptPath) };
}

/** Ensures all enclosing root scripts (outermost to innermost) are imported before running a target. */
export async function loadEnclosingRoots(scriptFile) {
  const scriptDir = dirname(scriptFile);
  const roots = findAncestorRootPaths(scriptDir);
  const loadedRoots = [];
  for (const rootDir of roots) {
    loadedRoots.push(sourceDirContext(rootDir));
    const rootScript = findRootScript(rootDir);
    if (rootScript && resolve(rootScript) !== resolve(scriptFile)) {
      await import(pathToFileURL(rootScript).href);
    }
  }
  return loadedRoots;
}

/** Resolves CLI target specs (e.g. `:foo`, `subdir:bar:baz`, `./script.mjs:fn`) into callable entries. */
export async function resolveTargets(targets) {
  const resolved = [];
  const touchedRoots = new Set();

  for (const target of targets) {
    const parts = target.split(":");
    if (parts.length <= 1 || !parts[1]) {
      throw new Error(`Target '${target}' is missing a method name to make`);
    }
    const scriptSpec = parts[0] || ".";
    const script = resolveScript(scriptSpec);
    if (script.error) {
      throw new Error(`Invalid script '${scriptSpec}': ${script.error}`);
    }

    const roots = await loadEnclosingRoots(script.script);
    for (const r of roots) {
      touchedRoots.add(r);
    }

    const mod = await import(pathToFileURL(script.script).href);
    for (let i = 1; i < parts.length; ++i) {
      const fnName = parts[i];
      if (typeof mod[fnName] !== "function") {
        throw new Error(
          `Target method '${fnName}' is not an exported function in ${script.script}`,
        );
      }
      resolved.push({
        label: `${parts[0]}:${fnName}`,
        scriptPath: script.script,
        fnName,
        fn: mod[fnName],
      });
    }
  }

  return { resolved, touchedRoots: Array.from(touchedRoots) };
}

export async function make(targets, options = {}) {
  if (!targets || targets.length === 0) {
    throw new Error("No targets specified to make");
  }

  const { resolved, touchedRoots } = await resolveTargets(targets);
  await Promise.all(resolved.map((entry) => resolveDepValue(entry.fn)));

  if (options.dumpConfig) {
    const useDefaults = options.dumpConfig === "defaults";
    for (const rootCtx of touchedRoots) {
      rootCtx.config.generateDefaults(useDefaults);
    }
  }

  log(`Built ${targets.join(" ")}`);
}
