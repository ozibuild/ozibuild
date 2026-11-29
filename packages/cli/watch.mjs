import { existsSync, lstatSync, readdirSync, watch } from "node:fs";
import { dirname, join, sep } from "node:path";
import { stdin } from "node:process";

import {
  beginBuildPass,
  resetWatcher,
  resolveDepValue,
  setWatcher,
} from "@ozibuild/core";
import { resolveTargets } from "./make.mjs";

export const MAX_WATCH_DIR_FILES = 1000;

function isNodeModulesPath(filePath) {
  if (!filePath) {
    return false;
  }
  const parts = filePath.split(/[\\/]/);
  return parts.includes("node_modules");
}

/**
 * Checks whether a directory contains at least `limit` files (recursively),
 * stopping early as soon as `limit` is reached and skipping `node_modules`.
 */
export function dirExceedsFileLimit(dirPath, limit = MAX_WATCH_DIR_FILES) {
  let count = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules") {
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(join(current, entry.name));
      } else {
        count++;
        if (count >= limit) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Coordinates watching leaf source dependencies for one or more build targets,
 * ignoring generated build outputs, `node_modules`, and directories with 1000+ files,
 * while invalidating in-memory build tasks on each rebuild pass.
 */
export class CliWatchManager {
  knownOutputs = new Set();
  watchers = new Map();
  scheduledTimer = undefined;
  running = false;
  pendingRebuild = false;
  closed = false;

  constructor(entries, options = {}) {
    this.entries = entries;
    this.debounceMs = options.debounceMs ?? 200;
    this.maxDirFiles = options.maxDirFiles ?? MAX_WATCH_DIR_FILES;
    this.onBuildComplete = options.onBuildComplete;
    this.onBuildError = options.onBuildError;
  }

  /** Watcher interface callback invoked by `make()`. */
  track(target, deps) {
    if (this.closed) {
      return;
    }
    if (target) {
      this.knownOutputs.add(target);
      const existingOutWatcher = this.watchers.get(target);
      if (existingOutWatcher) {
        existingOutWatcher.close();
        this.watchers.delete(target);
      }
    }

    for (const dep of deps) {
      if (
        !dep ||
        this.knownOutputs.has(dep) ||
        this.watchers.has(dep) ||
        isNodeModulesPath(dep)
      ) {
        continue;
      }
      if (!existsSync(dep)) {
        continue;
      }
      this.watchPath(dep);
    }
  }

  watchPath(depPath) {
    try {
      const isDir = lstatSync(depPath).isDirectory();
      if (isDir && dirExceedsFileLimit(depPath, this.maxDirFiles)) {
        return;
      }
      const watcher = isDir
        ? this.watchDir(depPath)
        : watch(depPath, () => this.scheduleBuild());
      if (watcher) {
        watcher.on?.("error", () => {
          this.watchers.delete(depPath);
        });
        this.watchers.set(depPath, watcher);
      }
    } catch {
      // Ignore transient watch errors on ephemeral files
    }
  }

  watchDir(dirPath) {
    const onDirEvent = (_eventType, filename) => {
      if (filename) {
        const rel = String(filename);
        if (isNodeModulesPath(rel)) {
          return;
        }
        const changedDir = dirname(join(dirPath, rel));
        if (
          changedDir !== dirPath &&
          changedDir.startsWith(dirPath + sep) &&
          dirExceedsFileLimit(changedDir, this.maxDirFiles)
        ) {
          return;
        }
      }
      if (dirExceedsFileLimit(dirPath, this.maxDirFiles)) {
        return;
      }
      this.scheduleBuild();
    };
    try {
      return watch(dirPath, { recursive: true }, onDirEvent);
    } catch {
      return watch(dirPath, onDirEvent);
    }
  }

  scheduleBuild() {
    if (this.closed) {
      return;
    }
    this.pendingRebuild = true;
    if (this.running) {
      return;
    }
    if (this.scheduledTimer != null) {
      clearTimeout(this.scheduledTimer);
    }
    this.scheduledTimer = setTimeout(() => {
      this.scheduledTimer = undefined;
      this.runBuild();
    }, this.debounceMs);
  }

  async runBuild() {
    if (this.closed || this.running) {
      return;
    }
    this.running = true;
    try {
      do {
        this.pendingRebuild = false;
        beginBuildPass();
        setWatcher(this);
        const label = this.entries.map((e) => e.label).join(" ");
        try {
          console.info(`(Re)building ${label}...`);
          await Promise.all(
            this.entries.map((entry) => resolveDepValue(entry.fn)),
          );
          console.info(`${label}: success`);
          this.onBuildComplete?.();
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          console.warn(`${label}: failure (${msg})`);
          this.onBuildError?.(e);
        } finally {
          resetWatcher(this);
        }
      } while (this.pendingRebuild && !this.closed);
    } finally {
      this.running = false;
    }
  }

  close() {
    this.closed = true;
    if (this.scheduledTimer != null) {
      clearTimeout(this.scheduledTimer);
      this.scheduledTimer = undefined;
    }
    for (const watcher of this.watchers.values()) {
      watcher.close();
    }
    this.watchers.clear();
    resetWatcher(this);
  }
}

export async function ozibuildWatch(targets, options = {}) {
  if (!targets || targets.length === 0) {
    throw new Error("No targets specified to watch");
  }
  const { resolved } = await resolveTargets(targets);
  const manager = new CliWatchManager(resolved, options);
  await manager.runBuild();
  stdin.resume();
  return manager;
}
