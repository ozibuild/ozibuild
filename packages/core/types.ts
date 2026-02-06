import { lstatSync } from "fs";
import { join } from "path";
import { checksum } from "./caching";

export interface OziEntity {
  readonly logPrefix: string;
  cacheId(): string;
  getCacheSignature(): string;
}

export class OziFile implements OziEntity {
  constructor(public readonly basePath: string, public readonly relativePath?: string) { }
  get logPrefix(): string {
    return this.relativePath || this.basePath;
  }
  cacheId(): string {
    return this.relativePath || this.basePath;
  }
  getCacheSignature(): string {
    return checksum(this.path);
  }
  get path(): string {
    return this.relativePath ? join(this.basePath, this.relativePath) : this.basePath;
  }
}

export class OziText implements OziEntity {
  constructor(public readonly text: string) { }
  get logPrefix(): string {
    return this.text;
  }
  cacheId(): string {
    return this.text;
  }
  getCacheSignature(): string {
    return checksum(this.text);
  }
}

export class OziDir implements OziEntity {
  constructor(public readonly basePath: string, public readonly relativePath?: string) { }
  get logPrefix(): string {
    return this.relativePath || this.basePath;

  }
  cacheId(): string {
    return this.relativePath || this.basePath;

  }
  getCacheSignature(): string {
    return lstatSync(join(this.basePath, this.relativePath || '')).atime.getTime().toString(16);
  }
  get path(): string {
    return this.relativePath ? join(this.basePath, this.relativePath) : this.basePath;
  }
}
