import { existsSync, lstatSync, opendirSync } from "node:fs";
import { basename, dirname, resolve, join } from "node:path";
import { stdout } from "node:process";
import { getExportedFunctions } from "./exported_functions.mjs";
import { resolveScript } from "./make.mjs";

const COMMANDS = ["config", "make", "version"];
const COMMON_FLAGS = ["--help"];
const CONFIG_ONLY_FLAGS = [
  "--config",
  "--merge-config",
  "--set",
  "--reset",
  "--outdir",
];
const MAKE_ONLY_FLAGS = ["--watch", "--dump-config"];

function listDirs(dirPath) {
  const dirnames = [];
  if (dirPath && (!existsSync(dirPath) || !lstatSync(dirPath).isDirectory())) {
    return dirnames;
  }
  const resolvedPath = dirPath ? resolve(dirPath) : process.cwd();
  try {
    const dir = opendirSync(resolvedPath);
    for (let subdir = dir.readSync(); subdir; subdir = dir.readSync()) {
      if (subdir.name.startsWith(".") || subdir.name === "node_modules") {
        continue;
      }
      if (subdir.isDirectory()) {
        dirnames.push(join(dirPath, subdir.name));
      }
    }
    dir.close();
  } catch {
    // Ignore silently
  }
  return dirnames;
}

function hasJavascriptExt(filename) {
  return (
    filename.endsWith(".js") ||
    filename.endsWith(".mjs") ||
    filename.endsWith(".cjs")
  );
}

function listScripts(dirPath) {
  const scripts = [];
  if (dirPath && (!existsSync(dirPath) || !lstatSync(dirPath).isDirectory())) {
    return scripts;
  }
  const resolvedPath = dirPath ? resolve(dirPath) : process.cwd();
  try {
    const dir = opendirSync(resolvedPath);
    for (let file = dir.readSync(); file; file = dir.readSync()) {
      if (file.isFile() && hasJavascriptExt(file.name)) {
        scripts.push(join(dirPath, file.name));
      }
    }
    dir.close();
  } catch {
    // Ignore silently
  }
  return scripts;
}

function completeDirs(target) {
  if (existsSync(target) && lstatSync(target).isDirectory()) {
    return listDirs(target);
  }
  const targetName = basename(target);
  if (targetName.indexOf(":") >= 0) {
    return [];
  }
  if (existsSync(target) && lstatSync(target).isFile()) {
    return [];
  }
  const dirs = listDirs(dirname(target));
  return dirs.filter((dir) => dir.startsWith(target));
}

function completeScripts(target) {
  if (existsSync(target) && lstatSync(target).isDirectory()) {
    return listScripts(target);
  }
  const targetName = basename(target);
  if (targetName.includes(":")) {
    return [];
  }
  if (existsSync(target) && lstatSync(target).isFile()) {
    return [];
  }
  const scripts = listScripts(dirname(target));
  return scripts.filter((script) => script.startsWith(target));
}

function resolveTargetScript(target) {
  if (target.includes(":")) {
    target = target.split(":", 2)[0];
  }
  if (target === "") {
    target = ".";
  }
  return resolveScript(target).script;
}

function listScriptMethods(script) {
  return getExportedFunctions(script);
}

function completeFunctions(word) {
  const lastColon = word.lastIndexOf(":");
  const target = lastColon === -1 ? word : word.substring(0, lastColon);
  const prefix = lastColon === -1 ? "" : word.substring(lastColon + 1);
  const script = resolveTargetScript(target);
  if (!script) {
    return [];
  }
  const methods = listScriptMethods(script).filter((m) => m.startsWith(prefix));
  return methods.map((method) => `${target}:${method}`);
}

export async function complete(args) {
  const compCWord = Number.parseInt(args[0]);
  const compWords = args.slice(1);
  const word = compWords[compCWord] || "";

  const completions = [];
  const firstArg = compWords[1];
  const isConfigContext = firstArg === "config";
  const isMakeContext =
    !firstArg || firstArg === "make" || !COMMANDS.includes(firstArg);

  if (word.startsWith("--")) {
    const allowedFlags = [...COMMON_FLAGS];
    if (isConfigContext) {
      allowedFlags.push(...CONFIG_ONLY_FLAGS);
    } else if (isMakeContext) {
      allowedFlags.push(...MAKE_ONLY_FLAGS);
    }
    completions.push(...allowedFlags.filter((flag) => flag.startsWith(word)));
    stdout.write(completions.join(" "));
    return;
  }

  if (compCWord === 1) {
    completions.push(...COMMANDS.filter((cmd) => cmd.startsWith(word)));
  }
  completions.push(...completeDirs(word));
  completions.push(...completeScripts(word));
  completions.push(...completeFunctions(word));

  stdout.write(completions.join(" "));
}
