import { spawn, SpawnOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { SourceDirContext } from "./context";
import {
  make,
  MakeContext,
  MakeDep,
  MakeEntity,
  MakeEntityInput,
  toEntity,
} from "./make";

/** Executes a shell command without a MakeContext and returns captured stdout. */
export async function execCmd(
  bin: string,
  args: string[] = [],
  options: SpawnOptions = {},
  stdin?: string,
  onOutput?: (chunk: string) => void,
): Promise<string> {
  let resolvedBin = bin;
  if (
    options.cwd &&
    !isAbsolute(bin) &&
    existsSync(join(options.cwd as string, bin))
  ) {
    resolvedBin = join(options.cwd as string, bin);
    onOutput?.(`cwd bin: ${resolvedBin}\n`);
  }
  return new Promise((resolve, reject) => {
    try {
      const cp = spawn(resolvedBin, args, { ...options, stdio: "pipe" });
      if (stdin) {
        cp.stdin.write(stdin);
        cp.stdin.end();
      }
      const stdoutChunks: string[] = [];
      const combinedChunks: string[] = [];

      cp.on("error", (e) => {
        reject(e);
      });

      cp.stdout.on("data", (data) => {
        const dataText = data?.toString() || "";
        stdoutChunks.push(dataText);
        combinedChunks.push(dataText);
        onOutput?.(dataText);
      });

      cp.stderr.on("data", (data) => {
        const dataText = data?.toString() || "";
        combinedChunks.push(dataText);
        onOutput?.(dataText);
      });

      cp.on("close", (code, signal) => {
        if (code !== 0 || signal != null) {
          const reason =
            signal != null ? `signal ${signal}` : `exit code ${code}`;
          reject(
            new Error(
              `${cp.spawnfile} exited with ${reason}\n\n${combinedChunks.join("")}`,
            ),
          );
          return;
        }
        resolve(stdoutChunks.join(""));
      });
    } catch (e) {
      reject(e);
    }
  });
}

/** Executes a command inside a {@link MakeContext}, logging progress/output and returning stdout. */
export async function cmd(
  ctx: MakeContext,
  bin: string,
  args: string[] = [],
  options: SpawnOptions = {},
  stdin?: string,
  stdout?: string[],
): Promise<string> {
  const cl = `${bin} ${(args || []).join(" ")}`.trim();
  ctx.appendLog(`${cl}\n`);
  const out = await execCmd(bin, args, options, stdin, (chunk) => {
    ctx.appendLog(chunk);
  });
  if (stdout != null && out.length > 0) {
    stdout.push(out);
  }
  return out;
}

/** Runs a cacheable build command wrapped in {@link make}. */
export async function makeCmd(
  ctx: SourceDirContext,
  params: {
    output: MakeEntityInput;
    bin: string;
    args?: (MakeEntity | string)[];
    deps?: MakeDep[];
    options?: SpawnOptions;
    stdin?: string;
    stdoutToFile?: boolean;
    stdout?: string[];
  },
): Promise<void> {
  const outputEntity: MakeEntity =
    typeof params.output === "string"
      ? toEntity(ctx, params.output, "output")
      : params.output;
  const outputPath =
    "file" in outputEntity
      ? ctx.resolveOutputPath(outputEntity.file)
      : "dir" in outputEntity
        ? ctx.resolveOutputPath(outputEntity.dir)
        : undefined;

  const resolvedArgs: string[] = [];
  const argDeps: MakeEntity[] = [];

  for (const arg of params.args || []) {
    if (typeof arg === "string") {
      resolvedArgs.push(arg);
    } else if ("file" in arg) {
      const resolved = ctx.resolvePath(arg.file);
      resolvedArgs.push(resolved);
      if (resolved !== outputPath) {
        argDeps.push({ file: resolved });
      }
    } else if ("dir" in arg) {
      const resolved = ctx.resolvePath(arg.dir);
      resolvedArgs.push(resolved);
      if (resolved !== outputPath) {
        argDeps.push({ dir: resolved });
      }
    } else if ("label" in arg) {
      resolvedArgs.push(arg.label);
    } else {
      throw new Error(`Unsupported arg entity: ${JSON.stringify(arg)}`);
    }
  }

  const cwd = (params.options?.cwd as string | undefined) || ctx.absolutePath;
  const explicitEnv = params.options?.env;
  const spawnOptions: SpawnOptions = {
    ...params.options,
    cwd,
    ...(explicitEnv
      ? { env: { ...process.env, ...explicitEnv } }
      : {}),
  };

  const cacheParams: string[] = [params.bin, ...resolvedArgs, `cwd:${cwd}`];
  if (params.stdin != null) {
    cacheParams.push(`stdin:${params.stdin}`);
  }
  if (explicitEnv) {
    const envHash = createHash("md5");
    const envEntries = Object.entries(explicitEnv)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    for (const [k, v] of envEntries) {
      envHash.update(`${k}=${v}\0`);
    }
    cacheParams.push(`env:${envHash.digest("hex")}`);
  }
  if (params.stdoutToFile) {
    cacheParams.push("stdoutToFile:true");
  }

  const allDeps: MakeDep[] = [...argDeps, ...(params.deps || [])];

  return make(ctx, {
    output: outputEntity,
    deps: allDeps,
    params: cacheParams,
    builder: async (makeContext: MakeContext) => {
      const out = await cmd(
        makeContext,
        params.bin,
        resolvedArgs,
        spawnOptions,
        params.stdin,
        params.stdout,
      );
      if (params.stdoutToFile && makeContext.output.filePath) {
        mkdirSync(dirname(makeContext.output.filePath), { recursive: true });
        writeFileSync(makeContext.output.filePath, out);
      }
    },
  });
}

/** Converts an object of key-values into CLI flags.
 *
 * A boolean `true` value becomes a flag without arguments.
 * A boolean `false` value is ignored.
 *
 * @param o object containing key-value flags
 * @param delimiter delimiter between key and value in the output args.
 */
export function objargs(o: Record<string, any>, delimiter = "="): string[] {
  const args: string[] = [];
  for (const [key, value] of Object.entries(o)) {
    if (value === false || value == null) {
      continue;
    }
    if (value === true) {
      args.push(makeFlag(key));
      continue;
    }
    let arg = makeFlag(key);
    if (delimiter !== " ") {
      arg += delimiter;
      arg += value;
    }
    args.push(arg);
    if (delimiter === " ") {
      args.push(`${value}`);
    }
  }
  return args;
}

function makeFlag(f: string): string {
  if (f.startsWith("-")) {
    return f;
  }
  return "--" + f;
}
