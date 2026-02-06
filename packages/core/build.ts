import { checksum } from "./caching";
import { OziEntity, OziFile, OziDir, OziText } from "./types";


export function executeCached<T>(outputs: OziEntity[], inputs: OziEntity[],
  executor: () => Promise<T>, cachedExecutor: () => Promise<T>): Promise<T> {
  const inputChecksum = checksum(inputs.map(input => input.getCacheSignature()).join(''));
  const outputChecksum = checksum(outputs.map(output => output.getCacheSignature()).join(''));
  if (inputChecksum === outputChecksum) {
    return cachedExecutor(); // Execute if inputs or outputs have changed
  }
  return executor().then((t) => {/** Update cache signatures here. */; return t; });
}


export class Buildable<T> {
  constructor(protected executor: () => Promise<T>) { }
  private output?: Promise<T>;
  async build(): Promise<T> {
    if (this.output == null) {
      this.output = this.executor();
    }
    return this.output;
  }
  chain<U>(next: (t: T) => Promise<U>): Buildable<U> {
    return new Buildable(async () => this.build().then(next));
  }
  then<U>(next: (t: T) => U): Buildable<U> {
    return new Buildable(async () => this.build().then(next));
  }
}

export type OziArg<T> = T | Promise<T> | Buildable<T>;

export function argBuild<T>(arg: OziArg<T>): Promise<T> {
  if (arg instanceof Buildable) {
    return arg.build();
  } else if (arg instanceof Promise) {
    return arg;
  }
  return Promise.resolve(arg);
}

export function argTransform<T, U>(arg: OziArg<T>, fn: (arg: T) => U): OziArg<U> {
  if (arg instanceof Buildable) {
    return arg.then(fn);
  } else if (arg instanceof Promise) {
    return arg.then(fn);
  }
  return fn(arg);
}

export function argValue<T>(arg: T | Promise<T> | Buildable<T>): Promise<T> {
  if (arg instanceof Buildable) {
    return arg.build();
  } else if (arg instanceof Promise) {
    return arg;
  }
  return Promise.resolve(arg);
}


export function argToInput(arg: string | OziFile | OziDir | OziText | any): OziEntity | undefined {
  if (arg instanceof OziFile || arg instanceof OziDir || arg instanceof OziText) {
    return arg;
  }
  if (typeof arg === 'string') {
    return new OziText(arg);
  }
  return undefined;
}

export function argToOutput(arg: { output: OziEntity } | any): OziEntity | undefined {
  if ('output' in arg) {
    return arg.output;
  }
  return undefined;
}

export function argsFlatten<T>(args: OziArg<T[]>[]): Buildable<T[]> {
  return new Buildable<T[]>(async () => (await Promise.all(args.map(argBuild))).flat());
}