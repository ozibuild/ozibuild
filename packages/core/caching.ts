import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

/** Cache info json content. */
export interface GenericCacheInfo {
  deps: {
    dep: string;
    checksum: string;
  }[];
  params: string[];
}

export interface CacheInfo {
  get isCacheHit(): boolean;
  save(): void;
}

export class NoCacheInfo implements CacheInfo {
  get isCacheHit() {
    return false;
  }
  save() {}
}

/** CacheInfo persisted as JSON for a file or directory output. */
export class FileCacheInfo implements CacheInfo {
  /** Initializes a cache info for an output file or directory.
   *
   * @param cacheInfoFile File containing previously cached information.
   * @param out Output file or directory being generated.
   * @param info The content of the cached information for the current run.
   */
  constructor(
    private cacheInfoFile: string,
    public out: string,
    private info: GenericCacheInfo,
  ) {}

  /**
   * Indicates whether the cache information indicates the output is up-to-date.
   */
  get isCacheHit(): boolean {
    if (!existsSync(this.out) || !existsSync(this.cacheInfoFile)) {
      return false;
    }
    let prevInfo: GenericCacheInfo;
    try {
      prevInfo = JSON.parse(
        readFileSync(this.cacheInfoFile, { encoding: "utf8" }),
      );
    } catch {
      return false;
    }
    if (
      !Array.isArray(prevInfo?.params) ||
      !Array.isArray(prevInfo?.deps) ||
      prevInfo.params.length !== this.info.params.length
    ) {
      return false;
    }
    for (let i = 0; i < this.info.params.length; ++i) {
      if (this.info.params[i] !== prevInfo.params[i]) {
        return false;
      }
    }
    const curDeps = new Map<string, string>();
    for (const dep of this.info.deps) {
      curDeps.set(dep.dep, dep.checksum);
    }
    const prevDeps = new Map<string, string>();
    for (const dep of prevInfo.deps) {
      prevDeps.set(dep.dep, dep.checksum);
    }
    if (curDeps.size !== prevDeps.size) {
      return false;
    }
    for (const [depKey, depChecksum] of Array.from(curDeps.entries())) {
      if (prevDeps.get(depKey) !== depChecksum) {
        return false;
      }
    }
    return true;
  }

  /** Updates the persisted cached information with the latest info. */
  save() {
    mkdirSync(dirname(this.cacheInfoFile), { recursive: true });
    writeFileSync(this.cacheInfoFile, JSON.stringify(this.info, null, "  "));
  }
}

/** Computes a deterministic MD5 checksum for a file (or directory if given a directory path). */
export function checksum(filePath: string): string {
  try {
    if (!existsSync(filePath)) {
      return "missing";
    }
    if (lstatSync(filePath).isDirectory()) {
      return dirChecksum(filePath);
    }
    const content = readFileSync(filePath);
    return createHash("md5").update(content).digest("hex");
  } catch {
    return "error";
  }
}

/** Computes a deterministic MD5 checksum of all files and subdirectories within a directory. */
export function dirChecksum(dirPath: string): string {
  try {
    if (!existsSync(dirPath) || !lstatSync(dirPath).isDirectory()) {
      return "missing";
    }
    const hash = createHash("md5");
    hashDirEntries(dirPath, "", hash);
    return hash.digest("hex");
  } catch {
    return "error";
  }
}

function hashDirEntries(
  baseDir: string,
  relPrefix: string,
  hash: ReturnType<typeof createHash>,
) {
  const entries = readdirSync(join(baseDir, relPrefix), {
    withFileTypes: true,
  }).sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const fullPath = join(baseDir, relPath);
    if (entry.isDirectory()) {
      hash.update(`D:${relPath}\n`);
      hashDirEntries(baseDir, relPath, hash);
    } else if (entry.isFile()) {
      hash.update(`F:${relPath}:${checksum(fullPath)}\n`);
    } else if (entry.isSymbolicLink()) {
      hash.update(`L:${relPath}\n`);
    }
  }
}
