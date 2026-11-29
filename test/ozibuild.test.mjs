import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, it } from "node:test";

import {
  beginBuildPass,
  make,
  makeCmd,
  objargs,
  resetBuildTasks,
  resetRootContexts,
  resolveDepValues,
  sourceDirContext,
  toEntity,
} from "../packages/core/index.js";
import {
  CliWatchManager,
  dirExceedsFileLimit,
} from "../packages/cli/watch.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CLI_BIN = join(REPO_ROOT, "packages/cli/ozibuild");

const tempDirs = [];

function createTempRoot() {
  const dir = mkdtempSync(join(tmpdir(), "ozibuild-test-"));
  tempDirs.push(dir);
  writeFileSync(join(dir, "oziroot.mjs"), "// test root\n");
  return dir;
}

afterEach(() => {
  resetBuildTasks();
  resetRootContexts();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("toEntity smart string conversion", () => {
  it("resolves existing source and output files/dirs, preferring source when unspecified", () => {
    const root = createTempRoot();
    const ctx = sourceDirContext(root);
    assert.equal(ctx.isRoot, true);

    const srcFile = join(root, "alpha");
    const srcDir = join(root, "mydir");
    writeFileSync(srcFile, "hello");
    mkdirSync(srcDir);

    assert.deepEqual(toEntity(ctx, "alpha"), { file: srcFile });
    assert.deepEqual(toEntity(ctx, "mydir"), { dir: srcDir });

    const outOnly = ctx.outputFile("beta");
    writeFileSync(outOnly, "out-beta");
    // Unspecified location checks source first, then output
    assert.deepEqual(toEntity(ctx, "beta"), { file: outOnly });
    // Explicit source doesn't find output-only file without extension -> label
    assert.deepEqual(toEntity(ctx, "beta", "source"), { label: "beta" });
    // Explicit output finds output file
    assert.deepEqual(toEntity(ctx, "beta", "output"), { file: outOnly });

    // When file exists in both source and output, unspecified picks source
    const bothOut = ctx.outputFile("alpha");
    writeFileSync(bothOut, "out-alpha");
    assert.deepEqual(toEntity(ctx, "alpha"), { file: srcFile });
    assert.deepEqual(toEntity(ctx, "alpha", "output"), { file: bothOut });
  });

  it("handles paths with slashes, well-known & 3-char extensions, and label fallback", () => {
    const root = createTempRoot();
    const ctx = sourceDirContext(root);

    // Non-existing with '/'
    assert.deepEqual(toEntity(ctx, "sub/newbin", "output"), {
      file: join(ctx.outputPath(false), "sub/newbin"),
    });
    assert.deepEqual(toEntity(ctx, "sub/newdir/", "output"), {
      dir: join(ctx.outputPath(false), "sub/newdir"),
    });

    // Well-known extensions (1, 2, 4 chars)
    assert.deepEqual(toEntity(ctx, "main.c"), { file: join(root, "main.c") });
    assert.deepEqual(toEntity(ctx, "app.ts"), { file: join(root, "app.ts") });
    assert.deepEqual(toEntity(ctx, "data.json", "output"), {
      file: join(ctx.outputPath(false), "data.json"),
    });

    // Any 3-char extension
    assert.deepEqual(toEntity(ctx, "custom.xyz", "output"), {
      file: join(ctx.outputPath(false), "custom.xyz"),
    });

    // Fallback to label
    assert.deepEqual(toEntity(ctx, "run-tests"), { label: "run-tests" });
    assert.deepEqual(toEntity(ctx, "build.unknownext"), {
      label: "build.unknownext",
    });

    // Absolute path
    assert.deepEqual(toEntity(ctx, "/tmp/nonexistent-ozi-file"), {
      file: "/tmp/nonexistent-ozi-file",
    });
  });
});

describe("make caching, deduplication, and promise-returning deps", () => {
  it("caches file outputs across build passes and invalidates on dep or param changes", async () => {
    const root = createTempRoot();
    const ctx = sourceDirContext(root);
    const src = join(root, "in.txt");
    writeFileSync(src, "v1");

    let runs = 0;
    const buildOut = (flag) =>
      make(ctx, {
        output: "out.txt",
        deps: ["in.txt"],
        params: [flag],
        builder: (mctx) => {
          runs++;
          mctx.appendLog(`building with ${flag}\n`);
          writeFileSync(
            mctx.output.filePath,
            `${readFileSync(src, "utf8")}:${flag}`,
          );
        },
      });

    await buildOut("A");
    assert.equal(runs, 1);
    assert.equal(readFileSync(ctx.resolveOutputPath("out.txt"), "utf8"), "v1:A");
    assert.equal(existsSync(join(root, ".ozibuild/logs/out.txt.log")), true);

    // Same build pass: deduplicated in-memory
    await buildOut("A");
    assert.equal(runs, 1);

    // Next build pass with unchanged dep & param: disk cache hit
    beginBuildPass();
    await buildOut("A");
    assert.equal(runs, 1);

    // Next build pass with changed param: cache miss -> rebuild
    beginBuildPass();
    await buildOut("B");
    assert.equal(runs, 2);
    assert.equal(readFileSync(ctx.resolveOutputPath("out.txt"), "utf8"), "v1:B");

    // Next build pass with changed dep content: cache miss -> rebuild
    writeFileSync(src, "v2");
    beginBuildPass();
    await buildOut("B");
    assert.equal(runs, 3);
    assert.equal(readFileSync(ctx.resolveOutputPath("out.txt"), "utf8"), "v2:B");
  });

  it("deduplicates diamond dependencies and accepts promise-returning dep functions", async () => {
    const root = createTempRoot();
    const ctx = sourceDirContext(root);
    writeFileSync(join(root, "base.txt"), "base");

    let baseRuns = 0;
    async function buildBase() {
      const out = ctx.resolveOutputPath("base.gen");
      await make(ctx, {
        output: { file: out },
        deps: [{ file: "base.txt" }],
        builder: () => {
          baseRuns++;
          writeFileSync(out, readFileSync(join(root, "base.txt"), "utf8") + "!");
        },
      });
      return out;
    }

    async function branch(suffix) {
      const out = ctx.resolveOutputPath(`branch-${suffix}.txt`);
      // Pass buildBase directly as a function returning a Promise!
      await make(ctx, {
        output: { file: out },
        deps: [buildBase],
        builder: () => {
          const baseContent = readFileSync(ctx.resolveOutputPath("base.gen"), "utf8");
          writeFileSync(out, `${baseContent}-${suffix}`);
        },
      });
      return out;
    }

    const [b1, b2] = await resolveDepValues([() => branch("1"), branch("2")]);
    assert.equal(baseRuns, 1);
    assert.equal(readFileSync(b1, "utf8"), "base!-1");
    assert.equal(readFileSync(b2, "utf8"), "base!-2");

    // Plain user async dep function (even without make()) runs once per build pass
    let plainRuns = 0;
    async function plainAsyncDep() {
      plainRuns++;
      return "computed";
    }
    const [r1, r2, r3] = await resolveDepValues([
      plainAsyncDep,
      plainAsyncDep,
      plainAsyncDep,
    ]);
    assert.equal(plainRuns, 1);
    assert.deepEqual([r1, r2, r3], ["computed", "computed", "computed"]);

    beginBuildPass();
    await resolveDepValues([plainAsyncDep, plainAsyncDep]);
    assert.equal(plainRuns, 2);
  });

  it("caches directory outputs and detects file edits inside directory deps", async () => {
    const root = createTempRoot();
    const ctx = sourceDirContext(root);
    const inputDir = join(root, "assets");
    mkdirSync(inputDir);
    writeFileSync(join(inputDir, "a.txt"), "one");

    let runs = 0;
    const buildDir = () =>
      make(ctx, {
        output: { dir: "bundle" },
        deps: [{ dir: "assets" }],
        builder: (mctx) => {
          runs++;
          mkdirSync(mctx.output.dirPath, { recursive: true });
          writeFileSync(
            join(mctx.output.dirPath, "out.txt"),
            readFileSync(join(inputDir, "a.txt"), "utf8"),
          );
        },
      });

    await buildDir();
    assert.equal(runs, 1);

    beginBuildPass();
    await buildDir();
    assert.equal(runs, 1);

    writeFileSync(join(inputDir, "a.txt"), "two");
    beginBuildPass();
    await buildDir();
    assert.equal(runs, 2);
  });

  it("throws when builder fails to produce output and retries after failure", async () => {
    const root = createTempRoot();
    const ctx = sourceDirContext(root);

    let shouldSucceed = false;
    const runTask = () =>
      make(ctx, {
        output: "result.txt",
        builder: (mctx) => {
          if (shouldSucceed) {
            writeFileSync(mctx.output.filePath, "ok");
          }
        },
      });

    await assert.rejects(runTask, /was not produced by builder/);

    // Even in the same pass, a failed task is retried rather than staying poisoned
    shouldSucceed = true;
    await runTask();
    assert.equal(readFileSync(ctx.resolveOutputPath("result.txt"), "utf8"), "ok");
  });
});

describe("makeCmd and objargs", () => {
  it("runs command, writes stdoutToFile, and respects extra implicit deps", async () => {
    const root = createTempRoot();
    const ctx = sourceDirContext(root);
    writeFileSync(join(root, "src.txt"), "hello world");
    writeFileSync(join(root, "extra.h"), "h1");

    const run = () =>
      makeCmd(ctx, {
        output: "out.txt",
        bin: "sed",
        args: ["s/world/ozi/g", { file: "src.txt" }],
        deps: [{ file: "extra.h" }],
        stdoutToFile: true,
      });

    await run();
    const outPath = ctx.resolveOutputPath("out.txt");
    assert.equal(readFileSync(outPath, "utf8"), "hello ozi");

    // Changing implicit dep triggers cache invalidation
    writeFileSync(join(root, "extra.h"), "h2");
    beginBuildPass();
    // Overwrite output to confirm it actually re-runs
    writeFileSync(outPath, "stale");
    await run();
    assert.equal(readFileSync(outPath, "utf8"), "hello ozi");
  });

  it("formats flags with objargs", () => {
    assert.deepEqual(
      objargs({ prefix: "/usr", shared: true, static: false, "-D": "1" }),
      ["--prefix=/usr", "--shared", "-D=1"],
    );
    assert.deepEqual(objargs({ o: "out.o" }, " "), ["--o", "out.o"]);
  });
});

describe("OzibuildConfig layering and persistence", () => {
  it("applies precedence, merge, reset, and generateDefaults", () => {
    const root = createTempRoot();
    const childRoot = join(root, "child");
    mkdirSync(childRoot);
    writeFileSync(join(childRoot, "oziroot.mjs"), "// child root\n");

    const parentCtx = sourceDirContext(root);
    const childCtx = sourceDirContext(childRoot);

    childCtx.config.setDefault("cpp.std", "c++17");
    assert.equal(childCtx.config.getOptional("cpp.std", "c++11"), "c++17");

    parentCtx.getChildConfig("child").setDefault("cpp.std", "c++20");
    assert.equal(childCtx.config.getOptional("cpp.std", "c++11"), "c++20");

    childCtx.config.set("cpp.std", "c++23");
    assert.equal(childCtx.config.getOptional("cpp.std", "c++11"), "c++23");

    childCtx.config.setOverride("cpp.std", "c++26");
    assert.equal(childCtx.config.getOptional("cpp.std", "c++11"), "c++26");

    childCtx.config.merge({ cpp: { opt: 2 }, other: true });
    assert.equal(childCtx.config.getOptional("cpp.opt"), 2);
    assert.equal(childCtx.config.getOptional("other"), true);

    childCtx.config.reset("cpp.opt");
    assert.equal(childCtx.config.getOptional("cpp.opt"), undefined);

    // Dump defaults for an accessed unset key
    childCtx.config.getOptional("my.feature", "enabled");
    childCtx.config.generateDefaults(true);
    const persisted = JSON.parse(
      readFileSync(join(childRoot, ".ozibuild/config.json"), "utf8"),
    );
    assert.equal(persisted.my.feature, "enabled");

    // outdir is always a string (even for numeric-looking values)
    childCtx.config.set("outdir", "123");
    assert.strictEqual(childCtx.config.outdir, "123");
    childCtx.config.setOverride("outdir", "456");
    assert.strictEqual(childCtx.config.outdir, "456");

    // outputFile respects skipDirCreation option
    const skipped = childCtx.outputFile("nested/skip/file.txt", true);
    assert.equal(existsSync(join(childRoot, "456/nested/skip")), false);
    const created = childCtx.outputFile("nested/create/file.txt");
    assert.equal(existsSync(join(childRoot, "456/nested/create")), true);
    assert.match(skipped, /nested\/skip\/file\.txt$/);
    assert.match(created, /nested\/create\/file\.txt$/);
  });
});

describe("CliWatchManager (--watch engine)", () => {
  it("rebuilds on leaf source edits without looping on intermediate generated outputs", async () => {
    const root = createTempRoot();
    const ctx = sourceDirContext(root);
    const src = join(root, "input.txt");
    writeFileSync(src, "initial");

    let buildCount = 0;
    let step1Runs = 0;
    let step2Runs = 0;

    async function pipeline() {
      const mid = ctx.resolveOutputPath("mid.txt");
      await make(ctx, {
        output: { file: mid },
        deps: [{ file: src }],
        builder: () => {
          step1Runs++;
          writeFileSync(mid, readFileSync(src, "utf8").toUpperCase());
        },
      });
      const finalOut = ctx.resolveOutputPath("final.txt");
      await make(ctx, {
        output: { file: finalOut },
        deps: [{ file: mid }],
        builder: () => {
          step2Runs++;
          writeFileSync(finalOut, `[${readFileSync(mid, "utf8")}]`);
        },
      });
    }

    let resolveSecondBuild;
    const secondBuildDone = new Promise((res) => {
      resolveSecondBuild = res;
    });

    const manager = new CliWatchManager([{ label: ":pipeline", fn: pipeline }], {
      debounceMs: 50,
      onBuildComplete: () => {
        buildCount++;
        if (buildCount === 2) {
          resolveSecondBuild();
        }
      },
    });

    try {
      await manager.runBuild();
      assert.equal(buildCount, 1);
      assert.equal(step1Runs, 1);
      assert.equal(step2Runs, 1);
      // Intermediate output must NOT be watched
      assert.equal(manager.watchers.has(ctx.resolveOutputPath("mid.txt")), false);
      assert.equal(manager.watchers.has(src), true);

      // Edit leaf source file
      writeFileSync(src, "updated");
      await Promise.race([
        secondBuildDone,
        new Promise((_, rej) =>
          setTimeout(() => rej(new Error("Timed out waiting for watch rebuild")), 3000),
        ),
      ]);

      // Wait briefly to verify no spurious extra rebuild loop occurs
      await new Promise((r) => setTimeout(r, 250));
      assert.equal(buildCount, 2);
      assert.equal(step1Runs, 2);
      assert.equal(step2Runs, 2);
      assert.equal(
        readFileSync(ctx.resolveOutputPath("final.txt"), "utf8"),
        "[UPDATED]",
      );
    } finally {
      manager.close();
    }
  });

  it("tracks deps and recovers automatically after an initial build failure", async () => {
    const root = createTempRoot();
    const ctx = sourceDirContext(root);
    const src = join(root, "spec.txt");
    writeFileSync(src, "BAD");

    let failures = 0;
    let resolveSuccess;
    const recovered = new Promise((res) => {
      resolveSuccess = res;
    });

    async function validateAndCopy() {
      const out = ctx.resolveOutputPath("checked.txt");
      await make(ctx, {
        output: { file: out },
        deps: [{ file: src }],
        builder: () => {
          const content = readFileSync(src, "utf8");
          if (content === "BAD") {
            throw new Error("invalid input");
          }
          writeFileSync(out, `OK:${content}`);
        },
      });
    }

    const manager = new CliWatchManager([{ label: ":check", fn: validateAndCopy }], {
      debounceMs: 50,
      onBuildError: () => {
        failures++;
      },
      onBuildComplete: () => {
        resolveSuccess();
      },
    });

    try {
      await manager.runBuild();
      assert.equal(failures, 1);
      assert.equal(manager.watchers.has(src), true);

      // Fix the file -> watcher triggers rebuild and succeeds
      writeFileSync(src, "GOOD");
      await Promise.race([
        recovered,
        new Promise((_, rej) =>
          setTimeout(() => rej(new Error("Timed out waiting for recovery rebuild")), 3000),
        ),
      ]);
      assert.equal(
        readFileSync(ctx.resolveOutputPath("checked.txt"), "utf8"),
        "OK:GOOD",
      );
    } finally {
      manager.close();
    }
  });
});

describe("Caching edge cases and stderr separation", () => {
  it("keeps cache files inside .ozibuild/cache when --outdir is external", async () => {
    const root = createTempRoot();
    const externalOut = mkdtempSync(join(tmpdir(), "ozibuild-ext-out-"));
    tempDirs.push(externalOut);

    const ctx = sourceDirContext(root);
    ctx.config.setOverride("outdir", externalOut);
    writeFileSync(join(root, "a.txt"), "data");

    await make(ctx, {
      output: "out.txt",
      deps: ["a.txt"],
      builder: (mctx) => {
        writeFileSync(mctx.output.filePath, "built");
      },
    });

    assert.equal(existsSync(join(externalOut, "out.txt")), true);
    assert.equal(existsSync(join(root, ".ozibuild/cache/out.txt.cache")), true);
    assert.equal(existsSync(join(externalOut, "out.txt.cache")), false);
  });

  it("writes only stdout (not stderr) when makeCmd uses stdoutToFile", async () => {
    const root = createTempRoot();
    const ctx = sourceDirContext(root);

    await makeCmd(ctx, {
      output: "clean.txt",
      bin: process.execPath,
      args: [
        "-e",
        'process.stdout.write("stdout-only"); process.stderr.write("stderr-warning");',
      ],
      stdoutToFile: true,
    });

    assert.equal(
      readFileSync(ctx.resolveOutputPath("clean.txt"), "utf8"),
      "stdout-only",
    );
    const logContent = readFileSync(
      join(root, ".ozibuild/logs/clean.txt.log"),
      "utf8",
    );
    assert.match(logContent, /stderr-warning/);
  });

  it("merges explicit env overlay and stores only a hash in cache file", async () => {
    const root = createTempRoot();
    const ctx = sourceDirContext(root);

    const runWithEnv = (secretVal) =>
      makeCmd(ctx, {
        output: "env.txt",
        bin: process.execPath,
        args: ["-e", 'process.stdout.write(process.env.OZI_SECRET || "");'],
        options: { env: { OZI_SECRET: secretVal } },
        stdoutToFile: true,
      });

    await runWithEnv("super-secret-value-1");
    assert.equal(
      readFileSync(ctx.resolveOutputPath("env.txt"), "utf8"),
      "super-secret-value-1",
    );

    const cacheContent = readFileSync(
      join(root, ".ozibuild/cache/env.txt.cache"),
      "utf8",
    );
    assert.equal(cacheContent.includes("super-secret-value-1"), false);
    assert.match(cacheContent, /"env:[0-9a-f]{32}"/);

    // Changing explicit env invalidates cache
    beginBuildPass();
    await runWithEnv("super-secret-value-2");
    assert.equal(
      readFileSync(ctx.resolveOutputPath("env.txt"), "utf8"),
      "super-secret-value-2",
    );
  });

  it("ignores node_modules and directories with 1000+ files in CliWatchManager", async () => {
    const root = createTempRoot();
    const nmDir = join(root, "node_modules");
    const bigDir = join(root, "big_dir");
    const smallDir = join(root, "small_dir");
    mkdirSync(nmDir);
    mkdirSync(bigDir);
    mkdirSync(smallDir);
    writeFileSync(join(nmDir, "pkg.js"), "export {};");
    writeFileSync(join(smallDir, "ok.txt"), "ok");
    for (let i = 0; i < 1000; i++) {
      writeFileSync(join(bigDir, `f${i}.txt`), "");
    }

    assert.equal(dirExceedsFileLimit(smallDir), false);
    assert.equal(dirExceedsFileLimit(bigDir), true);

    const manager = new CliWatchManager([]);
    try {
      manager.track("target", [nmDir, join(nmDir, "pkg.js"), bigDir, smallDir]);
      assert.equal(manager.watchers.has(nmDir), false);
      assert.equal(manager.watchers.has(join(nmDir, "pkg.js")), false);
      assert.equal(manager.watchers.has(bigDir), false);
      assert.equal(manager.watchers.has(smallDir), true);
    } finally {
      manager.close();
    }
  });
});

describe("CLI end-to-end", () => {
  it("runs hello_world and generate examples and enforces command-scoped flags", () => {
    const helloOut = execFileSync(process.execPath, [CLI_BIN, ":helloWorld"], {
      cwd: join(REPO_ROOT, "test/hello_world"),
      encoding: "utf8",
    });
    assert.match(helloOut, /Built :helloWorld/);

    const genOut = execFileSync(
      process.execPath,
      [CLI_BIN, "make", ":extendTextOut"],
      {
        cwd: join(REPO_ROOT, "test/generate"),
        encoding: "utf8",
      },
    );
    assert.match(genOut, /Built :extendTextOut/);
    assert.equal(
      readFileSync(
        join(REPO_ROOT, "test/generate/.ozibuild/dist/out-extended.txt"),
        "utf8",
      ).trim(),
      "Hello, Galaxy!!",
    );

    // CLI config --set / --reset / --merge-config / --outdir in an isolated temp root
    const cfgRoot = createTempRoot();
    const mergeFile = join(cfgRoot, "merge.json");
    writeFileSync(mergeFile, JSON.stringify({ nested: { a: 1, b: "two" } }));
    execFileSync(
      process.execPath,
      [
        CLI_BIN,
        "config",
        "--merge-config",
        mergeFile,
        "--set",
        "nested.c:http://example.com:8080",
        "--reset",
        "nested.a",
        "--outdir",
        "1234",
      ],
      { cwd: cfgRoot, encoding: "utf8" },
    );
    const savedCfg = JSON.parse(
      readFileSync(join(cfgRoot, ".ozibuild/config.json"), "utf8"),
    );
    assert.deepEqual(savedCfg, {
      nested: { b: "two", c: "http://example.com:8080" },
      outdir: "1234",
    });

    // Config-only flags on make must fail
    for (const badArgs of [
      ["make", "--outdir", "out", ":helloWorld"],
      ["make", "--set", "a:1", ":helloWorld"],
      ["make", "--reset", "a", ":helloWorld"],
      ["make", "--config", mergeFile, ":helloWorld"],
      ["make", "--merge-config", mergeFile, ":helloWorld"],
      ["--outdir", "out", ":helloWorld"],
    ]) {
      assert.throws(() => {
        execFileSync(process.execPath, [CLI_BIN, ...badArgs], {
          cwd: join(REPO_ROOT, "test/hello_world"),
          encoding: "utf8",
          stdio: "pipe",
        });
      });
    }

    // --watch and --dump-config on config command must fail
    for (const badArgs of [
      ["config", "--watch"],
      ["config", "--dump-config=keys"],
    ]) {
      assert.throws(() => {
        execFileSync(process.execPath, [CLI_BIN, ...badArgs], {
          cwd: join(REPO_ROOT, "test/hello_world"),
          encoding: "utf8",
          stdio: "pipe",
        });
      });
    }

    // Removed 'watch' subcommand must fail
    assert.throws(() => {
      execFileSync(process.execPath, [CLI_BIN, "watch", ":helloWorld"], {
        cwd: join(REPO_ROOT, "test/hello_world"),
        encoding: "utf8",
        stdio: "pipe",
      });
    });

    // Completion scopes flags strictly to config vs make
    const cmdCompletions = execFileSync(
      process.execPath,
      [CLI_BIN, "complete", "1", "ozibuild", ""],
      {
        cwd: join(REPO_ROOT, "test/hello_world"),
        encoding: "utf8",
      },
    );
    assert.equal(cmdCompletions.split(" ").includes("watch"), false);
    assert.equal(cmdCompletions.split(" ").includes("make"), true);

    const configFlagCompletions = execFileSync(
      process.execPath,
      [CLI_BIN, "complete", "2", "ozibuild", "config", "--"],
      {
        cwd: join(REPO_ROOT, "test/hello_world"),
        encoding: "utf8",
      },
    ).split(" ");
    assert.equal(configFlagCompletions.includes("--watch"), false);
    assert.equal(configFlagCompletions.includes("--outdir"), true);
    assert.equal(configFlagCompletions.includes("--set"), true);

    const makeFlagCompletions = execFileSync(
      process.execPath,
      [CLI_BIN, "complete", "2", "ozibuild", "make", "--"],
      {
        cwd: join(REPO_ROOT, "test/hello_world"),
        encoding: "utf8",
      },
    ).split(" ");
    assert.equal(makeFlagCompletions.includes("--watch"), true);
    assert.equal(makeFlagCompletions.includes("--dump-config"), true);
    assert.equal(makeFlagCompletions.includes("--outdir"), false);
    assert.equal(makeFlagCompletions.includes("--set"), false);
  });
});
