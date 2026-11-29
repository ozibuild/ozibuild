import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative } from "node:path";
import { CacheInfo, checksum, dirChecksum, FileCacheInfo, NoCacheInfo } from "./caching";
import { SourceDirContext } from "./context";
import { prefixError, prefixInfo, PrefixProgressLog } from "./log";
import { notifyWatcher } from "./watching";

/** Explicit representation of entity that represents a file. */
export interface FileEntity {
  /** File path, which can be absolute or relative. Relative path is dependent on context. */
  file: string;
}

/** Explicit representation of entity that represents a directory. */
export interface DirEntity {
  /** Dir path, which can be absolute or relative. Relative path is dependent on context. */
  dir: string;
}

/** Explicit representation of entity that represents a label. */
export interface LabelEntity {
  /** A label */
  label: string;
}

/** Explicit entity representation used in framework implementations. */
export type MakeEntity = FileEntity | DirEntity | LabelEntity;

/** Entity input accepted by final user-facing methods, allowing smart string conversion. */
export type MakeEntityInput = MakeEntity | string;

/** A dependency value, a promise producing it, or a function returning a promise (or value). */
export type Dep<T> = T | Promise<T> | (() => T | Promise<T>);

/** A dependency accepted by final make methods. */
export type MakeDep = Dep<MakeEntityInput>;

/** Specifies where a relative string entity should be resolved. */
export type EntityLocation = "source" | "output";

const WELL_KNOWN_EXTENSIONS = new Set([
  // 1-char
  ".c", ".h", ".o", ".a", ".d", ".s", ".m", ".r",
  // 2-char
  ".cc", ".hh", ".go", ".rs", ".py", ".js", ".ts", ".sh", ".md",
  ".so", ".gz", ".xz", ".bz", ".rb", ".pl", ".kt", ".cs", ".fs",
  ".mm", ".in", ".ac", ".am", ".mk", ".el", ".cl", ".cu", ".jl",
  ".hs", ".ml", ".ex",
  // 4+ char
  ".json", ".yaml", ".toml", ".html", ".xhtml", ".scss", ".less",
  ".wasm", ".java", ".class", ".gradle", ".cmake", ".make", ".proto",
  ".swift", ".scala", ".groovy", ".jpeg", ".webp", ".tiff", ".dylib",
  ".conf", ".lock", ".diff", ".patch", ".properties", ".jsonl", ".ndjson",
]);

function hasKnownFileExtension(value: string): boolean {
  const base = basename(value);
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) {
    return false;
  }
  const ext = base.slice(dotIdx).toLowerCase();
  if (WELL_KNOWN_EXTENSIONS.has(ext)) {
    return true;
  }
  return /^\.[a-z0-9]{3}$/.test(ext);
}

function stripTrailingSlash(p: string): string {
  const normalized = normalize(p);
  if (normalized.length > 1 && normalized.endsWith("/")) {
    return normalized.slice(0, -1);
  }
  return normalized;
}

/**
 * Converts a string into a typed {@link MakeEntity} within the given context.
 *
 * Resolution rules:
 * 1. If the path matches an existing file or directory (absolute, or relative to `source`,
 *    `output`, or either starting with `source` when `location` is omitted), returns a
 *    {@link FileEntity} or {@link DirEntity} with the resolved path.
 * 2. If the string contains `/`, treats it as a {@link DirEntity} when ending with `/`
 *    or as a {@link FileEntity} otherwise.
 * 3. If it has a well-known extension or any 3-character extension, treats it as a {@link FileEntity}.
 * 4. Otherwise falls back to a {@link LabelEntity}.
 */
export function toEntity(
  ctx: SourceDirContext,
  value: string,
  location?: EntityLocation,
): MakeEntity {
  const resolveFor = (loc: EntityLocation): string => {
    if (isAbsolute(value)) {
      return stripTrailingSlash(value);
    }
    return stripTrailingSlash(
      loc === "output"
        ? ctx.resolveOutputPath(value)
        : ctx.resolvePath(value),
    );
  };

  const candidates: string[] = isAbsolute(value)
    ? [stripTrailingSlash(value)]
    : location != null
      ? [resolveFor(location)]
      : [resolveFor("source"), resolveFor("output")];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return lstatSync(candidate).isDirectory()
        ? { dir: candidate }
        : { file: candidate };
    }
  }

  const resolvedPath = resolveFor(location ?? "source");

  if (value.includes("/")) {
    if (value.endsWith("/")) {
      return { dir: resolvedPath };
    }
    return { file: resolvedPath };
  }

  if (hasKnownFileExtension(value)) {
    return { file: resolvedPath };
  }

  return { label: value };
}

interface DepFnCacheEntry {
  epoch: number;
  failed?: boolean;
  promise: Promise<any>;
}

declare global {
  var oziDepFnCache: Map<Function, DepFnCacheEntry>;
}
globalThis.oziDepFnCache =
  globalThis.oziDepFnCache || new Map<Function, DepFnCacheEntry>();

/** Resolves a single {@link Dep} (value, promise, or function returning a value/promise).
 * Functions are deduplicated within the same build pass so shared dep functions launch at most once.
 */
export async function resolveDepValue<T>(dep: Dep<T>): Promise<T> {
  if (typeof dep === "function") {
    const fn = dep as () => T | Promise<T>;
    const cached = globalThis.oziDepFnCache.get(fn);
    if (
      cached != null &&
      !cached.failed &&
      cached.epoch === globalThis.ozibuildEpoch
    ) {
      return (await cached.promise) as T;
    }
    const entry: DepFnCacheEntry = {
      epoch: globalThis.ozibuildEpoch,
      promise: Promise.resolve()
        .then(() => fn())
        .catch((err) => {
          entry.failed = true;
          throw err;
        }),
    };
    globalThis.oziDepFnCache.set(fn, entry);
    return (await entry.promise) as T;
  }
  return await dep;
}

/** Resolves an array of {@link Dep} items in parallel. */
export async function resolveDepValues<T>(deps?: Dep<T>[]): Promise<T[]> {
  if (!deps || deps.length === 0) {
    return [];
  }
  return Promise.all(deps.map(resolveDepValue));
}

export interface MakeOutput {
  key: string;
  name: string;
  filePath?: string;
  cacheFile?: string;
  logFile?: string;
  dirPath?: string;
  label?: string;
}

export interface ResolvedEntity {
  filePath?: string;
  dirPath?: string;
  label?: string;
}

interface BuildTask {
  output: MakeOutput;
  deps: ResolvedEntity[];
  params: string[];
  epoch: number;
  failed?: boolean;
  result?: Promise<void>;
}

/** Context of execution for the builder function. */
export class MakeContext {
  constructor(private readonly task: BuildTask) {
    this.prefix = this.task.output.name;
    this.progressLogger = new PrefixProgressLog(this.prefix);
  }

  private readonly prefix: string;
  private readonly logChunks: string[] = [];

  /** Logger for progress updates. */
  readonly progressLogger: PrefixProgressLog;

  /** Resolved output metadata for the running task. */
  get output(): MakeOutput {
    return this.task.output;
  }

  /** Appends output text to the task log buffer and progress logger. */
  appendLog(text: string) {
    this.logChunks.push(text);
    this.progressLogger.log(text);
  }

  /** Writes collected task logs to the configured log file, if any. */
  flushLog(error?: unknown) {
    const logFile = this.task.output.logFile;
    if (!logFile) {
      return;
    }
    let content = this.logChunks.join("");
    if (error != null) {
      const errText = error instanceof Error ? error.message : String(error);
      if (!content.includes(errText)) {
        content = content ? `${content}\n${errText}\n` : `${errText}\n`;
      }
    }
    mkdirSync(dirname(logFile), { recursive: true });
    writeFileSync(logFile, content);
  }

  logTaskStart() {
    prefixInfo(this.prefix, "...");
  }

  logTaskCached() {
    prefixInfo(this.prefix, "\x1b[90mcached\x1b[0m");
  }

  logTaskFinished() {
    prefixInfo(this.prefix, "done");
  }

  logTaskFailed(error: unknown) {
    const msg = error instanceof Error ? error.message : String(error);
    prefixError(this.prefix, msg);
  }
}

declare global {
  var ozibuilds: Map<string, BuildTask>;
  var ozibuildEpoch: number;
}
globalThis.ozibuilds = globalThis.ozibuilds || new Map<string, BuildTask>();
globalThis.ozibuildEpoch = globalThis.ozibuildEpoch ?? 0;

/** Advances the build pass epoch so subsequent `make()` calls re-check disk cache (used by `--watch`). */
export function beginBuildPass(): void {
  globalThis.ozibuildEpoch++;
}

/** Clears all in-memory build tasks and advances the build pass epoch. */
export function resetBuildTasks(): void {
  globalThis.ozibuilds.clear();
  globalThis.oziDepFnCache.clear();
  globalThis.ozibuildEpoch++;
}

/** Ensures a builder function is executed only if necessary, to produce the specified output.
 *
 * Follows the paradigm of standard make & Makefile: given an output and a list of
 * dependencies, executes the corresponding builder when the output doesn't exist or when
 * dependencies/params have changed.
 *
 * The output can be a file, a directory, a label, or a string (converted via {@link toEntity}).
 * In case of a label, in-pass deduplication occurs without disk caching.
 *
 * Dependencies can be explicit entities, strings (converted via {@link toEntity}),
 * promises, or functions returning promises.
 *
 * @param ctx Source directory context
 * @param params.output the entity that is promised to exist after builder finishes
 * @param params.deps dependencies to produce the output
 * @param params.params ordered invariant string parameters affecting the output
 * @param params.builder function that produces the output
 *
 * @returns a promise that resolves when the builder completes, or immediately
 * when the builder has already been invoked in this build pass or the output is cached.
 */
export async function make(
  ctx: SourceDirContext,
  params: {
    output: MakeEntityInput;
    deps?: MakeDep[];
    params?: string[];
    builder: (makeCtx: MakeContext) => void | Promise<void>;
  },
): Promise<void> {
  const outputEntity: MakeEntity =
    typeof params.output === "string"
      ? toEntity(ctx, params.output, "output")
      : params.output;
  const output = resolveOutput(ctx, outputEntity);

  const rawDeps = await resolveDepValues(params.deps);
  const depEntities: MakeEntity[] = rawDeps.map((dep) =>
    typeof dep === "string" ? toEntity(ctx, dep) : dep,
  );
  const deps = depEntities.map((entity) => resolveDep(ctx, entity));
  const taskParams = params.params ?? [];

  const watchTarget = output.filePath || output.dirPath || output.key;
  const watchDeps = deps
    .map((d) => d.filePath || d.dirPath)
    .filter((p): p is string => p != null && p !== watchTarget);
  notifyWatcher(watchTarget, watchDeps);

  let buildTask = globalThis.ozibuilds.get(output.key);
  if (buildTask != null && shouldRebuild(buildTask, output, deps, taskParams)) {
    globalThis.ozibuilds.delete(output.key);
    buildTask = undefined;
  }
  if (buildTask != null && buildTask.result != null) {
    return buildTask.result;
  }

  buildTask = {
    output,
    deps,
    params: taskParams,
    epoch: globalThis.ozibuildEpoch,
  };
  globalThis.ozibuilds.set(output.key, buildTask);

  const makeContext = new MakeContext(buildTask);
  const cacheInfo = makeCacheInfo(output, deps, taskParams);

  if (cacheInfo.isCacheHit) {
    makeContext.logTaskCached();
    buildTask.result = Promise.resolve();
  } else {
    makeContext.logTaskStart();
    if (output.filePath) {
      mkdirSync(dirname(output.filePath), { recursive: true });
    } else if (output.dirPath) {
      mkdirSync(dirname(output.dirPath), { recursive: true });
    }

    const activeTask = buildTask;
    buildTask.result = Promise.resolve()
      .then(() => params.builder(makeContext))
      .then(() => {
        if (output.filePath && !existsSync(output.filePath)) {
          throw new Error(
            `Output file ${output.filePath} was not produced by builder`,
          );
        }
        if (output.dirPath && !existsSync(output.dirPath)) {
          throw new Error(
            `Output directory ${output.dirPath} was not produced by builder`,
          );
        }
        cacheInfo.save();
        makeContext.flushLog();
        makeContext.logTaskFinished();
      })
      .catch((error) => {
        activeTask.failed = true;
        makeContext.flushLog(error);
        makeContext.logTaskFailed(error);
        throw error;
      })
      .finally(() => {
        makeContext.progressLogger.finish();
      });
  }
  return buildTask.result;
}

function relativeMetadataPath(
  ctx: SourceDirContext,
  absolutePath: string,
): { name: string; relMeta: string } {
  const outputRoot = ctx.root.outputPath(false);
  const relToOut = relative(outputRoot, absolutePath);
  if (relToOut !== "" && !relToOut.startsWith("..") && !isAbsolute(relToOut)) {
    return { name: relToOut, relMeta: relToOut };
  }
  const relToRoot = relative(ctx.root.absolutePath, absolutePath);
  if (relToRoot !== "" && !relToRoot.startsWith("..") && !isAbsolute(relToRoot)) {
    return { name: relToRoot, relMeta: join("_root", relToRoot) };
  }
  const hash = createHash("md5").update(absolutePath).digest("hex").slice(0, 12);
  return {
    name: absolutePath,
    relMeta: join("_ext", `${hash}_${basename(absolutePath)}`),
  };
}

function resolveOutput(ctx: SourceDirContext, output: MakeEntity): MakeOutput {
  if ("file" in output) {
    const absoluteFilePath = stripTrailingSlash(ctx.resolveOutputPath(output.file));
    const { name, relMeta } = relativeMetadataPath(ctx, absoluteFilePath);
    return {
      key: absoluteFilePath,
      name,
      filePath: absoluteFilePath,
      cacheFile: join(ctx.root.cachePath, `${relMeta}.cache`),
      logFile: join(ctx.root.logPath, `${relMeta}.log`),
    };
  }
  if ("dir" in output) {
    const absoluteDirPath = stripTrailingSlash(ctx.resolveOutputPath(output.dir));
    const { name, relMeta } = relativeMetadataPath(ctx, absoluteDirPath);
    return {
      key: absoluteDirPath,
      name,
      dirPath: absoluteDirPath,
      cacheFile: join(ctx.root.cachePath, `${relMeta}.dir.cache`),
      logFile: join(ctx.root.logPath, `${relMeta}.log`),
    };
  }
  if ("label" in output) {
    return {
      key: `${ctx.absolutePath}:${output.label}`,
      name: output.label,
      label: output.label,
    };
  }
  throw new Error(`Unsupported output entity: ${JSON.stringify(output)}`);
}

function resolveDep(ctx: SourceDirContext, dep: MakeEntity): ResolvedEntity {
  if ("file" in dep) {
    return {
      filePath: stripTrailingSlash(ctx.resolvePath(dep.file)),
    };
  }
  if ("dir" in dep) {
    return {
      dirPath: stripTrailingSlash(ctx.resolvePath(dep.dir)),
    };
  }
  if ("label" in dep) {
    return {
      label: dep.label,
    };
  }
  throw new Error(`Unsupported dep entity: ${JSON.stringify(dep)}`);
}

function shouldRebuild(
  buildTask: BuildTask,
  _output: MakeOutput,
  deps: ResolvedEntity[],
  params: string[],
): boolean {
  if (buildTask.failed) {
    return true;
  }
  if (buildTask.epoch !== globalThis.ozibuildEpoch) {
    return true;
  }
  if (
    buildTask.params.length !== params.length ||
    buildTask.deps.length !== deps.length
  ) {
    return true;
  }
  for (let i = 0; i < params.length; ++i) {
    if (buildTask.params[i] !== params[i]) {
      return true;
    }
  }
  const prevDepKeys = new Set(
    buildTask.deps.map((d) => `f:${d.filePath ?? ""}|d:${d.dirPath ?? ""}|l:${d.label ?? ""}`),
  );
  const curDepKeys = new Set(
    deps.map((d) => `f:${d.filePath ?? ""}|d:${d.dirPath ?? ""}|l:${d.label ?? ""}`),
  );
  if (prevDepKeys.size !== curDepKeys.size) {
    return true;
  }
  for (const key of Array.from(curDepKeys)) {
    if (!prevDepKeys.has(key)) {
      return true;
    }
  }
  return false;
}

function makeCacheInfo(
  output: MakeOutput,
  deps: ResolvedEntity[],
  params: string[],
): CacheInfo {
  const outPath = output.filePath ?? output.dirPath;
  if (outPath != null && output.cacheFile != null) {
    return new FileCacheInfo(output.cacheFile, outPath, {
      deps: deps.map(depWithChecksum),
      params,
    });
  }
  return new NoCacheInfo();
}

function depWithChecksum(dep: ResolvedEntity): { dep: string; checksum: string } {
  if (dep.filePath) {
    return {
      dep: dep.filePath,
      checksum: checksum(dep.filePath),
    };
  }
  if (dep.dirPath) {
    return {
      dep: dep.dirPath,
      checksum: dirChecksum(dep.dirPath),
    };
  }
  return {
    dep: dep.label || "",
    checksum: "",
  };
}
