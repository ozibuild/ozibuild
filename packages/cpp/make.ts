import { existsSync } from "node:fs";
import { join } from "node:path";
import { makeCmd, objargs, SourceDirContext } from "@ozibuild/core";
import { requireBin } from "./syslib";

export async function make(
  ctx: SourceDirContext,
  name: string,
  params: {
    dir: string;
    configure?: Record<string, any>;
    targets?: string[];
    install?: boolean;
  },
): Promise<string> {
  ctx.outputPath(true);
  const dir = params.dir;
  if (existsSync(join(dir, "configure.ac"))) {
    await requireBin(ctx, "autoreconf");
    await requireBin(ctx, "libtool");
    await makeCmd(ctx, {
      output: { file: join(dir, "configure") },
      bin: "autoreconf",
      args: ["-fi"],
      deps: [{ file: join(dir, "configure.ac") }],
      options: { cwd: dir },
    });
  }
  await makeCmd(ctx, {
    output: { file: join(dir, "Makefile") },
    bin: "./configure",
    args: objargs(params.configure || {}),
    deps: [{ file: join(dir, "configure") }],
    options: { cwd: dir },
  });
  await requireBin(ctx, "make");
  await makeCmd(ctx.root, {
    output: { label: `make:${dir}:${name}` },
    bin: "make",
    args: ["-j"].concat(params.targets || []),
    options: { cwd: dir },
  });
  if (params.install) {
    await makeCmd(ctx.root, {
      output: { label: `make-install:${dir}:${name}` },
      bin: "make",
      args: ["install"],
      options: { cwd: dir },
    });
  }
  return dir;
}
