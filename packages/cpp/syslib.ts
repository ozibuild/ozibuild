import { readFileSync, writeFileSync } from "node:fs";

import {
  cmd,
  make,
  MakeContext,
  prefixError,
  SourceDirContext,
} from "@ozibuild/core";
import { CppLibrary } from "./cpp_lang";

declare global {
  var oziSyslibOutputs: Map<string, string>;
}
globalThis.oziSyslibOutputs =
  globalThis.oziSyslibOutputs || new Map<string, string>();

function sanitizeFileSegment(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export async function requireBin(
  ctx: SourceDirContext,
  tool: string,
  message?: string,
): Promise<string> {
  const label = `requireBin:${tool}`;
  const cacheKey = `${ctx.root.absolutePath}:${label}`;
  await make(ctx.root, {
    output: { label },
    params: ["which", tool],
    builder: async (makeContext: MakeContext) => {
      try {
        const out = await cmd(makeContext, "which", [tool], {});
        globalThis.oziSyslibOutputs.set(cacheKey, out);
      } catch {
        prefixError(
          tool,
          `required binary (${tool}) could not be resolved: ${message || ""}`,
        );
        throw new Error(`Required binary (${tool}) could not be resolved.`);
      }
    },
  });
  return globalThis.oziSyslibOutputs.get(cacheKey) ?? "";
}

export async function requireCmd(
  ctx: SourceDirContext,
  args: string[],
  message?: string,
): Promise<string> {
  const label = `requireCmd:${args.join(" ")}`;
  const cacheKey = `${ctx.root.absolutePath}:${label}`;
  await make(ctx.root, {
    output: { label },
    params: args,
    builder: async (makeContext: MakeContext) => {
      try {
        const out = await cmd(makeContext, args[0], args.slice(1), {});
        globalThis.oziSyslibOutputs.set(cacheKey, out);
      } catch {
        prefixError(
          args[0],
          `${message || "Following command should succeed"}: ${args.join(" ")}`,
        );
        throw new Error(`Required command failed: ${args.join(" ")}`);
      }
    },
  });
  return globalThis.oziSyslibOutputs.get(cacheKey) ?? "";
}

export async function pkgConfig(
  ctx: SourceDirContext,
  module: string,
): Promise<CppLibrary> {
  const outFile = ctx.root.outputFile(
    `.pkgconfig/${sanitizeFileSegment(module)}.json`,
  );
  await make(ctx.root, {
    output: { file: outFile },
    deps: [],
    params: ["pkg-config", module, `cwd:${ctx.root.absolutePath}`],
    builder: async (makeContext: MakeContext) => {
      const spawnOpts = { cwd: ctx.root.absolutePath };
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
