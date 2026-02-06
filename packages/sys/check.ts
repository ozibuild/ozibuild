import { check, prefixError } from "../core";
import { SourceDirContext } from "../core";
import { cmd } from "../core";

export async function requireBin(
  ctx: SourceDirContext,
  bin: string,
  message?: string,
) {
  try {
    await cmd("which", [bin], { cwd: ctx.sourcePath });
  } catch (e) {
    prefixError(bin, `Required binary [${bin}] not found: ${message || ""}`);
    throw e;
  }
}

export async function requireCmd(
  ctx: SourceDirContext,
  cmdLine: string,
  message?: string,
) {
  const args = cmdLine.split(" ");
  try {
    await cmd(args[0], args.slice(1), { cwd: ctx.sourcePath });
  } catch (e) {
    prefixError(
      args[0],
      `Required command [${cmdLine}] failed: ${message || ""}`,
    );
    throw e;
  }
}
