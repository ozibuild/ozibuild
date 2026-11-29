/**
 * @summary Entry point for the source hierarchy.
 */

import { existsSync } from "node:fs";
import { dirname, join, normalize } from "node:path";

const ROOT_SCRIPTS = ["oziroot", "ozi-root", "ozi_root"];
const JS_EXT = ["mjs", "cjs", "js"];

/** Returns the full path to the root script in `dirPath`, or `null` if none exists. */
export function findRootScript(dirPath: string): string | null {
  for (const script of ROOT_SCRIPTS) {
    for (const ext of JS_EXT) {
      const candidate = join(dirPath, `${script}.${ext}`);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}

export function isRootPath(path: string): boolean {
  return findRootScript(path) != null;
}

export function findRootPath(path: string): string | null {
  let rootPath = normalize(path);
  while (rootPath) {
    if (isRootPath(rootPath)) {
      return rootPath;
    }
    const parent = dirname(rootPath);
    if (parent === rootPath) {
      break;
    }
    rootPath = parent;
  }
  return null;
}

/** Finds all enclosing root paths for `path`, ordered from outermost to innermost. */
export function findAncestorRootPaths(path: string): string[] {
  const roots: string[] = [];
  let current = normalize(path);
  while (current) {
    if (isRootPath(current)) {
      roots.push(current);
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return roots.reverse();
}
