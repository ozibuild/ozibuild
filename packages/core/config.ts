import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * @summary Manages configuration object hierarchy for build purposes.
 */
export class OzibuildConfig {
  constructor(private path: string) {
    this.json = this.loadFromDisk();
  }

  private json: Record<string, any>;
  private overrides: Record<string, any> = {};
  private parentDefaults: Record<string, any> = {};
  private defaults: Record<string, any> = {};
  private accessedKeys = new Map<string, any>();

  private loadFromDisk(): Record<string, any> {
    if (!existsSync(this.path)) {
      return {};
    }
    try {
      const content = readFileSync(this.path, { encoding: "utf8" });
      return JSON.parse(content);
    } catch {
      return {};
    }
  }

  private saveToDisk() {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(this.json, null, 2) + "\n");
  }

  /** Reloads persisted configuration from disk. */
  reload() {
    this.json = this.loadFromDisk();
  }

  /** Gets a setting, throws an error when setting is not specified. */
  getRequired(objectPath: string): any {
    const value = this.getOptional(objectPath);
    if (value === undefined) {
      throw new Error(`Missing required configuration setting: ${objectPath}`);
    }
    return value;
  }

  /** Gets a setting, applying precedence:
   * 1. Transient CLI override
   * 2. User-specified persisted config (.ozibuild/config.json)
   * 3. Default from outer/top-level root build script
   * 4. Default from closest root build script
   * 5. Fallback `defaultValue` parameter
   */
  getOptional(objectPath: string, defaultValue?: any): any {
    if (!this.accessedKeys.has(objectPath) || defaultValue !== undefined) {
      this.accessedKeys.set(objectPath, defaultValue);
    }
    const overrideVal = getNested(this.overrides, objectPath);
    if (overrideVal !== undefined) {
      return overrideVal;
    }
    const userVal = getNested(this.json, objectPath);
    if (userVal !== undefined && userVal !== null) {
      return userVal;
    }
    const parentDefault = getNested(this.parentDefaults, objectPath);
    if (parentDefault !== undefined) {
      return parentDefault;
    }
    const localDefault = getNested(this.defaults, objectPath);
    if (localDefault !== undefined) {
      return localDefault;
    }
    return defaultValue;
  }

  /** Special case: outdir (always returned as a string). */
  get outdir(): string {
    return String(this.getOptional("outdir", ".ozibuild/dist"));
  }

  /** Sets a transient in-memory override. */
  setOverride(objectPath: string, value: any) {
    const castVal = objectPath === "outdir" ? String(value) : autoCast(value);
    setNested(this.overrides, objectPath, castVal);
  }

  /** Sets a programmatic default value for this root (not persisted unless dumped). */
  setDefault(objectPath: string, value: any) {
    setNested(
      this.defaults,
      objectPath,
      objectPath === "outdir" ? String(value) : value,
    );
  }

  /** Sets a programmatic default value coming from an enclosing/parent root. */
  setParentDefault(objectPath: string, value: any) {
    setNested(
      this.parentDefaults,
      objectPath,
      objectPath === "outdir" ? String(value) : value,
    );
  }

  /** Replaces all persisted configuration values. */
  setAll(config: Record<string, any>) {
    this.json = deepClone(config || {});
    if (this.json.outdir != null) {
      this.json.outdir = String(this.json.outdir);
    }
    this.saveToDisk();
  }

  /** Deep-merges the given config object into persisted configuration values. */
  merge(config: Record<string, any>) {
    deepMerge(this.json, config || {});
    if (this.json.outdir != null) {
      this.json.outdir = String(this.json.outdir);
    }
    this.saveToDisk();
  }

  /** Sets a single persisted configuration value. */
  set(objectPath: string, value: any) {
    const castVal = objectPath === "outdir" ? String(value) : autoCast(value);
    setNested(this.json, objectPath, castVal);
    this.saveToDisk();
  }

  /** Removes a persisted configuration value and any children under it. */
  reset(objectPath: string) {
    deleteNested(this.json, objectPath);
    this.saveToDisk();
  }

  /** Persists queried settings that are not yet set in `.ozibuild/config.json`.
   *
   * @param useDefaults when true, writes resolved default values; when false, writes `null`.
   */
  generateDefaults(useDefaults: boolean) {
    for (const [objectPath, fallbackDefault] of Array.from(
      this.accessedKeys.entries(),
    )) {
      const existing = getNested(this.json, objectPath);
      if (existing !== undefined) {
        continue;
      }
      if (useDefaults) {
        const parentDefault = getNested(this.parentDefaults, objectPath);
        const localDefault = getNested(this.defaults, objectPath);
        const value =
          parentDefault !== undefined
            ? parentDefault
            : localDefault !== undefined
              ? localDefault
              : fallbackDefault !== undefined
                ? fallbackDefault
                : null;
        setNested(this.json, objectPath, value);
      } else {
        setNested(this.json, objectPath, null);
      }
    }
    this.saveToDisk();
  }
}

function getNested(obj: Record<string, any>, objectPath: string): any {
  const parts = objectPath.split(".");
  let current: any = obj;
  for (const part of parts) {
    if (current == null || typeof current !== "object" || !(part in current)) {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

function setNested(obj: Record<string, any>, objectPath: string, value: any) {
  const parts = objectPath.split(".");
  let current = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (
      current[parts[i]] == null ||
      typeof current[parts[i]] !== "object" ||
      Array.isArray(current[parts[i]])
    ) {
      current[parts[i]] = {};
    }
    current = current[parts[i]];
  }
  current[parts[parts.length - 1]] = value;
}

function deleteNested(obj: Record<string, any>, objectPath: string) {
  const parts = objectPath.split(".");
  let current: any = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (current == null || typeof current !== "object") {
      return;
    }
    current = current[parts[i]];
  }
  if (current != null && typeof current === "object") {
    delete current[parts[parts.length - 1]];
  }
}

function deepMerge(target: Record<string, any>, source: Record<string, any>) {
  for (const [key, value] of Object.entries(source)) {
    if (
      value != null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      target[key] != null &&
      typeof target[key] === "object" &&
      !Array.isArray(target[key])
    ) {
      deepMerge(target[key], value);
    } else {
      target[key] = deepClone(value);
    }
  }
}

function deepClone<T>(value: T): T {
  if (value == null || typeof value !== "object") {
    return value;
  }
  return JSON.parse(JSON.stringify(value));
}

function autoCast(value: any): any {
  if (typeof value !== "string") {
    return value;
  }
  if (/^-?(0|[1-9][0-9]*)$/.test(value)) {
    return parseInt(value, 10);
  }
  if (/^-?(0|[1-9][0-9]*)\.[0-9]+$/.test(value)) {
    return parseFloat(value);
  }
  if (value === "true" || value === "false") {
    return value === "true";
  }
  return value;
}
