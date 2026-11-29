/** @module core */
import { findRootPath } from "./root";

import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { OzibuildConfig } from "./config";
import { check } from "./check";

/** Represents the context of a directory within source tree, which consists of:
 *
 * - Reference to the source directory, its parent and the source root.
 * - Access to configuration(s).
 * - Resolved output directory configured for the source directory.
 *
 * Most tools use the SourceDirContext for locating inputs in source tree
 * and derive the path of target outputs.
 *
 * It is expected to be initiated only in the scripts for the source directory,
 * see {@link sourceDirContext} for examples.
 *
 * @summary Represents the context of a source directory.
 */
export class SourceDirContext {
  /** Constructor used by {@link sourceDirContext}. Don't use directly.
   *
   * @param root root context containing this source context. null for root
   * @param parent direct parent context for this source context. null for root.
   * @param path absolute path for root or relative path for non-root.
   */
  constructor(
    root: SourceDirContext | null,
    parent: SourceDirContext | null,
    path: string,
  ) {
    this.root = root || this;
    if (this.root === this) {
      this.parent = undefined;
      this.absolutePath = path;
      this.sourcePath = ".";
      this.config = new OzibuildConfig(join(path, ".ozibuild/config.json"));
    } else {
      this.parent = parent!;
      this.absolutePath = join(this.root.absolutePath, path);
      this.sourcePath = path;
      this.config = this.root.config;
    }
  }

  public readonly root: SourceDirContext;

  /** Indicates whether this is the root of the source tree. */
  get isRoot() {
    return this.root === this;
  }

  public readonly parent?: SourceDirContext;

  public readonly absolutePath: string;
  public readonly sourcePath: string;

  public readonly config: OzibuildConfig;

  /**
   * Resolves a path relative to this source directory to an absolute path.
   * If the given path is already absolute, no changes are made.
   *
   * @param relativePath path to resolve, relative to this directory or absolute.
   * @return resolved absolute path.
   */
  resolvePath(relativePath: string): string {
    if (isAbsolute(relativePath)) {
      return normalize(relativePath);
    }
    return normalize(join(this.absolutePath, relativePath));
  }

  /** Computes the output directory path corresponding to this source directory. */
  outputPath(mkdirs: boolean): string {
    const rootOutdir = this.config.outdir;
    const rootOutputPath = resolve(this.root.absolutePath, rootOutdir);
    const outputPath = join(rootOutputPath, this.sourcePath);
    if (mkdirs) {
      mkdirSync(outputPath, { recursive: true });
    }
    return outputPath;
  }

  /** Resolves a path relative to this directory's output path without creating directories. */
  resolveOutputPath(filename: string): string {
    if (isAbsolute(filename)) {
      return normalize(filename);
    }
    return normalize(join(this.outputPath(false), filename));
  }

  /** Computes the full path of a filename relative to the output path.
   * Creates parent directories unless `skipDirCreation` is true.
   */
  outputFile(filename: string, skipDirCreation = false): string {
    if (isAbsolute(filename)) {
      if (!skipDirCreation) {
        mkdirSync(dirname(filename), { recursive: true });
      }
      return normalize(filename);
    }
    const fullPath = join(this.outputPath(!skipDirCreation), filename);
    if (!skipDirCreation) {
      mkdirSync(dirname(fullPath), { recursive: true });
    }
    return normalize(fullPath);
  }

  get cachePath(): string {
    return join(this.root.absolutePath, ".ozibuild/cache", this.sourcePath);
  }

  get logPath(): string {
    return join(this.root.absolutePath, ".ozibuild/logs", this.sourcePath);
  }

  /** Returns a config handle for setting parent-level defaults on a nested child root. */
  getChildConfig(childDir: string): {
    setDefault: (objectPath: string, value: any) => void;
    config: OzibuildConfig;
  } {
    const childCtx = sourceDirContext(this.resolvePath(childDir));
    return {
      config: childCtx.config,
      setDefault: (objectPath: string, value: any) => {
        childCtx.config.setParentDefault(objectPath, value);
      },
    };
  }

  private children = new Map<string, SourceDirContext>();

  /** Ensures the given direct sub-directory of this source path is initialized. */
  initChild(dir: string): SourceDirContext {
    let dirConfig = this.children.get(dir);
    if (!dirConfig) {
      dirConfig = new SourceDirContext(
        this.root,
        this,
        join(this.sourcePath, dir),
      );
      this.children.set(dir, dirConfig);
    }
    return dirConfig;
  }
}

/** Gets the initialized SourceDirContext for the given directory. */
function initSourceDirContext(
  root: SourceDirContext,
  sourcePath: string,
): SourceDirContext {
  if (!sourcePath || sourcePath === ".") {
    return root;
  }
  let dirContext = root;
  for (const dir of sourcePath.split("/")) {
    if (dir && dir !== ".") {
      dirContext = dirContext.initChild(dir);
    }
  }
  return dirContext;
}

declare global {
  var oziRootContexts: Map<string, SourceDirContext>;
}
globalThis.oziRootContexts =
  globalThis.oziRootContexts || new Map<string, SourceDirContext>();

function getRootContext(rootPath: string): SourceDirContext {
  if (!globalThis.oziRootContexts.has(rootPath)) {
    globalThis.oziRootContexts.set(
      rootPath,
      new SourceDirContext(null, null, rootPath),
    );
  }
  return globalThis.oziRootContexts.get(rootPath)!;
}

/** Clears cached root contexts (mainly useful in tests). */
export function resetRootContexts(): void {
  globalThis.oziRootContexts.clear();
}

/** Gets the {@link SourceDirContext} for the given source directory.
 *
 * Recommended Usage:
 *
 * ```js
 * // ozibuild.cjs
 * const { sourceDirContext } = require('@ozibuild/core');
 * const ctx = sourceDirContext(__dirname);
 * ```
 *
 * ```js
 * // ozibuild.mjs
 * import { sourceDirContext } from '@ozibuild/core';
 * const ctx = sourceDirContext(import.meta.dirname);
 * ```
 *
 * @summary References the source directory for ozibuild manipulation.
 */
export function sourceDirContext(sourceDirPath: string): SourceDirContext {
  check(
    isAbsolute(sourceDirPath),
    "Directory initialization requires absolute paths, use __dirname or import.meta.dirname of the target source directory.",
  );
  const rootPath = findRootPath(sourceDirPath);
  check(
    rootPath != null,
    `Cannot find root for '${sourceDirPath}'. Ensure oziroot.{js,mjs,cjs} exists at the root level.`,
  );
  return initSourceDirContext(
    getRootContext(rootPath!),
    relative(rootPath!, sourceDirPath),
  );
}
