import { argBuild, Buildable, executeCached, OziArg, argToInput, argToOutput } from "./build";
import { OziEntity, OziFile, OziDir } from "./types";
import { SourceDirContext } from "./context";

export interface CmdOutputArg {
  readonly arg: string;
  readonly output: OziEntity;
}

export function cmdOutputFile(output: OziFile) {
  return { arg: output.path, output };
}

type CmdInputArg = string | OziFile;

type CmdArg = CmdInputArg | CmdOutputArg;


function toArg(arg: CmdArg): string {
  if (arg instanceof OziFile) {
    return arg.path;
  }
  if (typeof (arg) === 'string') {
    return arg;
  }
  if ('arg' in arg) {
    return arg['arg'];
  }
  throw new Error(`Invalid command argument: `)
}

export function cmd(ctx: SourceDirContext, params: {
  cmd: string;
  args?: OziArg<CmdArg>[];
  deps?: OziArg<OziEntity>[];
}): Buildable<string> {
  return new Buildable(async () => {
    const builtArgs = params.args == null ? [] : await Promise.all(params.args.map(argBuild));
    const builtDeps = params.deps == null ? [] : await Promise.all(params.deps.map(argBuild));
    const inputs = builtArgs.map(argToInput).filter(input => input != null).concat(builtDeps);
    const outputs = builtArgs.map(argToOutput).filter(output => output != null);
    const args = [params.cmd].concat(builtArgs.map(toArg));
    return executeCached(outputs, inputs, async () => {
      return '';
    }, async () => {
      return '';
    })
  });
}

