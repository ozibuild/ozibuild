import { makeCmd, sourceDirContext } from "@ozibuild/core";
import { generateTextOut } from "./subdir/ozibuild.mjs";

const ctx = sourceDirContext(import.meta.dirname);

export async function extendTextOut() {
  const input = await generateTextOut();
  const out = ctx.resolveOutputPath("out-extended.txt");
  await makeCmd(ctx, {
    output: "out-extended.txt",
    bin: "sed",
    args: ["s/Sun/Galaxy/g", { file: input }],
    stdoutToFile: true,
  });
  return out;
}
