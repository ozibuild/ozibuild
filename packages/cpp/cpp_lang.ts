import { copyFileSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";

import {
  cmd,
  Dep,
  log,
  logOutputAction,
  make,
  makeCmd,
  MakeContext,
  MakeEntity,
  resolveDepValues,
  SourceDirContext,
} from "@ozibuild/core";

/** Represents an output cpp object. */
export interface CppObject {
  /** .o file for the compiled cpp. */
  obj: string;
}

/** Compiles a single c++ source to object.
 *
 * @param ctx source directory context. `cpp.include` and `cpp.flags` are read from context.
 * @param params.src source file, relative to source directory or absolute
 * @param params.deps header/file dependencies
 * @param params.cflags compilation flags passed explicitly
 *
 * @returns a promise of the compiled cpp object.
 */
export async function cppCompile(
  ctx: SourceDirContext,
  params: {
    src: string;
    deps: string[];
    cflags: string[];
  },
): Promise<CppObject> {
  const obasename = basename(params.src, extname(params.src)) + ".o";
  const obj = ctx.outputFile(obasename);
  const cflagsFromConfig = ctx.config.getOptional("cpp.flags", []) as string[];
  const args: (MakeEntity | string)[] = [
    "-c",
    "-o",
    obj,
    ...cflagsFromConfig,
    ...params.cflags,
    { file: params.src },
  ];
  await makeCmd(ctx, {
    output: { file: obj },
    bin: "g++",
    args,
    deps: params.deps.map((dep) => ({ file: dep })),
  });
  return { obj };
}

/** Represents the output of a compiled c++ library
 * and instructions on how it should be linked.
 */
export interface CppLibrary {
  /** cflags required for compiling against the library, e.g. includes */
  cflags: string[];
  /** ldflags required for linking against the library, e.g. libraries */
  ldflags: string[];
  /** The library archive file (libX.a). */
  lib?: string;
  /** Headers, as absolute path to their sources, which are part of the library */
  hdrs?: string[];
  /** Shared libraries that are part of the library. */
  sharedLibs?: string[];
}

function selectIncludes(ctx: SourceDirContext): string[] {
  return ctx.config.getOptional("cpp.include", []) as string[];
}

/** Builds a static library from C++ source files. */
export async function cppLibrary(
  ctx: SourceDirContext,
  lib: string,
  params: {
    hdrs?: string[];
    srcs: string[];
    deps?: Dep<CppLibrary>[];
  },
): Promise<CppLibrary> {
  const outdir = ctx.outputPath(true);
  const outlib = join(outdir, `lib${lib}.a`);
  const hdrs = (params.hdrs || []).map((hdr) => ctx.resolvePath(hdr));
  const resolvedDeps = await resolveDepValues(params.deps);
  const includes = selectIncludes(ctx);
  const cflags = dedupe(
    resolvedDeps
      .flatMap((dep) => dep.cflags)
      .concat(includes.map((include) => `-I${include}`)),
  );
  const hdrDeps = dedupe(
    hdrs.concat(resolvedDeps.flatMap((dep) => dep.hdrs || [])),
  );
  const resolvedObjs = await Promise.all(
    params.srcs.map((src) => cppCompile(ctx, { src, deps: hdrDeps, cflags })),
  );
  const objs = resolvedObjs.map((resolvedObj) => resolvedObj.obj);
  const arArgs = ["rcs", outlib, ...objs];
  await make(ctx, {
    output: { file: outlib },
    deps: objs.map((obj) => ({ file: obj })),
    params: ["ar", ...arArgs, `cwd:${outdir}`],
    builder: async (makeContext: MakeContext) => {
      rmSync(outlib, { force: true });
      await cmd(makeContext, "ar", arArgs, { cwd: outdir });
    },
  });
  return {
    hdrs,
    cflags,
    ldflags: [`-L${outdir}`, `-l${lib}`].concat(
      dedupe(resolvedDeps.flatMap((dep) => dep.ldflags)),
    ),
    lib: outlib,
  };
}

/** Provides a headers only library from C++ source headers. */
export async function cppHeadersLibrary(
  ctx: SourceDirContext,
  params: {
    include: string;
    hdrs?: string[];
    deps?: Dep<CppLibrary>[];
  },
): Promise<CppLibrary> {
  if (params.deps) {
    await resolveDepValues(params.deps);
  }
  return {
    hdrs: (params.hdrs || []).map((hdr) => ctx.resolvePath(hdr)),
    cflags: [`-I${ctx.resolvePath(params.include)}`],
    ldflags: [],
  };
}

export interface CppBinary {
  bin: string;
  sharedLibs?: string[];
}

export async function cppBinary(
  ctx: SourceDirContext,
  bin: string,
  params: {
    srcs: string[];
    deps?: Dep<CppLibrary>[];
  },
): Promise<CppBinary> {
  const outdir = ctx.outputPath(true);
  const outbin = join(outdir, bin);
  const resolvedDeps = await resolveDepValues(params.deps);
  const cflags = dedupe(resolvedDeps.flatMap((dep) => dep.cflags));
  const hdrDeps = dedupe(resolvedDeps.flatMap((dep) => dep.hdrs || []));
  const resolvedObjs = await Promise.all(
    params.srcs.map((src) => cppCompile(ctx, { src, deps: hdrDeps, cflags })),
  );
  const sharedLibs = dedupe(
    resolvedDeps.flatMap((dep) => dep.sharedLibs || []),
  );
  const objs = resolvedObjs.map((resolvedObj) => resolvedObj.obj);
  const ldflags = dedupe(
    resolvedDeps
      .flatMap((resolvedDep) => resolvedDep.ldflags)
      .concat(ctx.config.getOptional("cpp.ldflags", []) as string[]),
  );
  const depLibs = resolvedDeps
    .map((resolvedDep) => resolvedDep.lib)
    .filter((lib): lib is string => lib != null);
  const args: (MakeEntity | string)[] = [
    "-o",
    outbin,
    ...objs.map((obj) => ({ file: obj })),
    ...ldflags,
  ];
  await makeCmd(ctx, {
    output: { file: outbin },
    bin: "g++",
    args,
    deps: depLibs.map((lib) => ({ file: lib })),
  });
  return { bin: outbin, sharedLibs };
}

export async function cppTest(
  ctx: SourceDirContext,
  bin: string,
  params: {
    srcs: string[];
    deps?: Dep<CppLibrary>[];
    data?: string[];
  },
): Promise<CppBinary> {
  const test = await cppBinary(ctx, bin, params);
  const cwd = dirname(test.bin);
  const out = ctx.outputPath(true);
  const dataOuts: string[] = (params.data || []).map((d) => join(out, d));
  await Promise.all(
    (params.data || []).map((d, idx) =>
      make(ctx, {
        output: { file: dataOuts[idx] },
        deps: [{ file: d }],
        builder: () => {
          copyFileSync(ctx.resolvePath(d), dataOuts[idx]);
        },
      }),
    ),
  );
  const stdout: string[] = [];
  const hasSharedLibs = test.sharedLibs != null && test.sharedLibs.length > 0;
  await make(ctx, {
    output: { label: basename(test.bin) },
    deps: [{ file: test.bin }, ...dataOuts.map((d) => ({ file: d }))],
    params: [test.bin, `cwd:${ctx.outputPath(false)}`],
    builder: async (makeContext: MakeContext) => {
      logOutputAction(test.bin, "testing...", { cwd });
      await cmd(
        makeContext,
        test.bin,
        [],
        {
          cwd: ctx.outputPath(false),
          ...(hasSharedLibs
            ? { env: { ...process.env, LD_PRELOAD: test.sharedLibs!.join(":") } }
            : {}),
        },
        undefined,
        stdout,
      );
      if (stdout.length > 0) {
        log(stdout.join(""));
      }
    },
  });
  return test;
}

/** Given a list of strings, keeps only the last occurrence (preserving link order). */
function dedupe(a: string[]): string[] {
  const s = new Map<string, number>();
  a.forEach((e) => s.set(e, (s.get(e) || 0) + 1));
  return a.filter((e) => {
    const c = (s.get(e) || 1) - 1;
    s.set(e, c);
    return c === 0;
  });
}
