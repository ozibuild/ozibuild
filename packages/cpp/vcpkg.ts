import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  cmd,
  Dep,
  make,
  MakeContext,
  MakeEntity,
  resolveDepValue,
  SourceDirContext,
} from "@ozibuild/core";
import { CppLibrary } from "./cpp_lang";

export interface VcpkgRoot {
  /** Directory where vcpkg packages are installed. */
  dir: string;
  /** Root of the virtual system is installed, e.g. x64-linux/ */
  system: string;
}

declare global {
  var oziVcpkgQueue: Promise<void>;
}
globalThis.oziVcpkgQueue = globalThis.oziVcpkgQueue || Promise.resolve();

function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = globalThis.oziVcpkgQueue.then(fn, fn);
  globalThis.oziVcpkgQueue = next.then(
    () => {},
    () => {},
  );
  return next;
}

/** Ensures vcpkg files specified in vcpkg.json from the given source directory are installed. */
export async function vcpkgInstall(ctx: SourceDirContext): Promise<VcpkgRoot> {
  const outdir = join(ctx.outputPath(true), "vcpkg_installed");
  const out: VcpkgRoot = {
    dir: outdir,
    system: join(outdir, "x64-linux"),
  };
  const vcpkgJson = ctx.resolvePath("vcpkg.json");
  const args = ["--x-install-root", out.dir, "install"];
  await make(ctx, {
    output: { dir: out.dir },
    deps: [{ file: vcpkgJson }],
    params: ["vcpkg", ...args, `cwd:${ctx.absolutePath}`],
    builder: (makeContext: MakeContext) =>
      runSerialized(async () => {
        await cmd(makeContext, "vcpkg", args, { cwd: ctx.absolutePath });
      }),
  });
  return out;
}

function sanitizeFileSegment(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function findPkgConfigDeps(
  ctx: SourceDirContext,
  resolvedRoot: VcpkgRoot,
  module: string,
): MakeEntity[] {
  const seen = new Set<string>();
  const deps: MakeEntity[] = [];
  const addIfExists = (filePath: string) => {
    if (!seen.has(filePath) && existsSync(filePath)) {
      seen.add(filePath);
      deps.push({ file: filePath });
    }
  };
  addIfExists(join(resolvedRoot.system, "lib/pkgconfig", `${module}.pc`));
  addIfExists(join(resolvedRoot.system, "share/pkgconfig", `${module}.pc`));
  addIfExists(ctx.resolvePath("vcpkg.json"));
  addIfExists(ctx.root.resolvePath("vcpkg.json"));
  return deps;
}

/** Runs pkg-config within vcpkg_installed output and returns cached cpp library flags. */
export async function vcpkgPkgConfig(
  ctx: SourceDirContext,
  vcpkgRoot: Dep<VcpkgRoot>,
  module: string,
): Promise<CppLibrary> {
  const resolvedRoot = await resolveDepValue(vcpkgRoot);
  const pkgConfigPath = [
    join(resolvedRoot.system, "lib/pkgconfig/"),
    join(resolvedRoot.system, "share/pkgconfig/"),
  ].join(":");
  const rootKey = createHash("md5")
    .update(resolvedRoot.dir)
    .digest("hex")
    .slice(0, 8);
  const outFile = ctx.root.outputFile(
    `.vcpkg-pkgconfig/${rootKey}_${sanitizeFileSegment(module)}.json`,
  );
  const deps = findPkgConfigDeps(ctx, resolvedRoot, module);

  await make(ctx.root, {
    output: { file: outFile },
    deps,
    params: [
      "vcpkg-pkg-config",
      module,
      pkgConfigPath,
      `cwd:${ctx.root.absolutePath}`,
    ],
    builder: async (makeContext: MakeContext) => {
      const spawnOpts = {
        cwd: ctx.root.absolutePath,
        env: {
          ...process.env,
          PKG_CONFIG_PATH: pkgConfigPath,
        },
      };
      const [cflagsRaw, ldflagsRaw] = await Promise.all([
        cmd(makeContext, "pkg-config", ["--cflags", module], spawnOpts),
        cmd(makeContext, "pkg-config", ["--libs", module], spawnOpts),
      ]);
      const libInfo: CppLibrary = {
        cflags: cflagsRaw
          .split(" ")
          .map((cflag) => cflag.trim())
          .filter((cflag) => !!cflag),
        ldflags: ldflagsRaw
          .split(" ")
          .map((ldflag) => ldflag.trim())
          .filter((ldflag) => !!ldflag),
      };
      writeFileSync(outFile, JSON.stringify(libInfo, null, 2));
    },
  });

  return JSON.parse(readFileSync(outFile, "utf8")) as CppLibrary;
}

function dedupe(a: string[]): string[] {
  const s = new Map<string, number>();
  a.forEach((e) => s.set(e, (s.get(e) || 0) + 1));
  return a.filter((e) => {
    const c = (s.get(e) || 1) - 1;
    s.set(e, c);
    return c === 0;
  });
}

export async function vcpkgCustomLib(
  _ctx: SourceDirContext,
  vcpkg: Dep<VcpkgRoot>,
  params: {
    hdrs?: string[];
    includes?: string[];
    cflags?: string[];
    ldflags?: string[];
  },
): Promise<CppLibrary> {
  const vcpkgRoot = await resolveDepValue(vcpkg);
  const hdrs = (params.hdrs || []).map((hdr) => join(vcpkgRoot.system, hdr));
  const includes = dedupe(
    (params.includes || [])
      .map((include) => join(vcpkgRoot.system, include))
      .concat(hdrs.map((hdr) => dirname(hdr))),
  );
  const cflags = dedupe(
    (params.cflags || []).concat(includes.map((include) => `-I${include}`)),
  );
  const ldflags = params.ldflags || [];
  return {
    hdrs,
    cflags,
    ldflags,
  };
}

export async function vcpkgHeaderLib(
  ctx: SourceDirContext,
  vcpkg: Dep<VcpkgRoot>,
  hdr: string,
): Promise<CppLibrary> {
  return vcpkgCustomLib(ctx, vcpkg, { hdrs: [hdr] });
}
