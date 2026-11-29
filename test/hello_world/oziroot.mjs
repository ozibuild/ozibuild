import { makeCmd, sourceDirContext } from "@ozibuild/core";

const ctx = sourceDirContext(import.meta.dirname);

export async function helloWorld() {
  return await makeCmd(ctx, {
    output: "hello",
    bin: "echo",
    args: ["Hello, World!"],
  });
}
