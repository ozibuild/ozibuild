import { makeCmd, sourceDirContext } from "@ozibuild/core";

const ctx = sourceDirContext(import.meta.dirname);

export async function generateTextOut() {
  const out = ctx.resolveOutputPath("out.txt");
  await makeCmd(ctx, {
    output: "out.txt",
    bin: "sed",
    args: ["s/World/Sun/g", { file: "input.txt" }],
    stdoutToFile: true,
  });
  return out;
}
