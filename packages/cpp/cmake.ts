import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  cmd,
  make,
  makeCmd,
  MakeContext,
  SourceDirContext,
} from "@ozibuild/core";

export async function cmakeGitLib(
  ctx: SourceDirContext,
  name: string,
  params: {
    gitUrl: string;
    gitBranch?: string;
    cmakeDefs?: Record<string, any>;
    makeTargets?: string[];
  },
): Promise<string> {
  const cwd = ctx.outputPath(true);
  const dir = join(cwd, name);

  // Deduplicate clone/checkout/pull as a single per-pass task so concurrent targets never race.
  await make(ctx.root, {
    output: { label: `git:${dir}` },
    params: ["git", params.gitUrl, params.gitBranch || "", dir],
    builder: async (makeContext: MakeContext) => {
      if (existsSync(join(dir, ".git"))) {
        if (params.gitBranch) {
          await cmd(makeContext, "git", ["checkout", params.gitBranch], {
            cwd: dir,
          });
        }
        await cmd(makeContext, "git", ["pull"], { cwd: dir });
      } else {
        const args = ["clone", params.gitUrl, name];
        if (params.gitBranch) {
          args.push(`--branch=${params.gitBranch}`);
        }
        await cmd(makeContext, "git", args, { cwd });
      }
    },
  });

  const buildDir = join(dir, "build");
  if (!existsSync(buildDir)) {
    mkdirSync(buildDir, { recursive: true });
  }
  await makeCmd(ctx, {
    output: { file: join(buildDir, "CMakeCache.txt") },
    bin: "cmake",
    args: [".."].concat(cmakeDefsFlags(params.cmakeDefs)),
    deps: [{ file: join(dir, "CMakeLists.txt") }],
    options: { cwd: buildDir },
  });
  await makeCmd(ctx.root, {
    output: { label: `make:${buildDir}:${name}` },
    bin: "make",
    args: ["-j"].concat(params.makeTargets || []),
    options: { cwd: buildDir },
  });
  return dir;
}

function cmakeDefsFlags(defs?: Record<string, any>): string[] {
  if (!defs) {
    return [];
  }
  const flags: string[] = [];
  for (const def in defs) {
    flags.push(`-D${def}=${defs[def]}`);
  }
  return flags;
}
