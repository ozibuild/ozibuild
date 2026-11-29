import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, it } from "node:test";
import { pathToFileURL } from "node:url";

import {
  beginBuildPass,
  resetBuildTasks,
  resetRootContexts,
  sourceDirContext,
} from "../packages/core/index.js";
import {
  cmakeGitLib,
  cppLibrary,
  pkgConfig,
  requireBin,
  requireCmd,
  vcpkgCustomLib,
  vcpkgHeaderLib,
  vcpkgInstall,
  vcpkgPkgConfig,
} from "../packages/cpp/index.js";
import { git } from "../packages/sys/index.js";
import { CliWatchManager } from "../packages/cli/watch.mjs";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const CLI_BIN = join(REPO_ROOT, "packages/cli/ozibuild");
const CPP_FIXTURE_DIR = join(REPO_ROOT, "test/cpp");

// Disable ccache wrapper so g++ runs cleanly even in read-only home environments
process.env.CCACHE_DISABLE = "1";

const tempDirs = [];

/** Copies the materialized test/cpp project into a fresh temp directory for mutation/watch tests. */
function cloneCppFixture() {
  const dir = mkdtempSync(join(tmpdir(), "ozibuild-cpp-copy-"));
  tempDirs.push(dir);
  cpSync(CPP_FIXTURE_DIR, dir, {
    recursive: true,
    filter: (src) => {
      const rel = src.slice(CPP_FIXTURE_DIR.length);
      return !rel.startsWith("/.ozibuild") && !rel.startsWith("/node_modules");
    },
  });
  mkdirSync(join(dir, "node_modules/@ozibuild"), { recursive: true });
  symlinkSync(
    join(REPO_ROOT, "packages/core"),
    join(dir, "node_modules/@ozibuild/core"),
  );
  symlinkSync(
    join(REPO_ROOT, "packages/cpp"),
    join(dir, "node_modules/@ozibuild/cpp"),
  );
  return dir;
}

function createTempDir(prefix = "ozibuild-cpp-aux-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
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

describe("Materialized test/cpp project (CLI & multi-directory builds)", () => {
  it("builds :app and runs app:appTest directly against test/cpp via CLI", () => {
    const buildOut = execFileSync(process.execPath, [CLI_BIN, "make", ":app"], {
      cwd: CPP_FIXTURE_DIR,
      encoding: "utf8",
    });
    assert.match(buildOut, /Built :app/);

    const appBin = join(CPP_FIXTURE_DIR, ".ozibuild/dist/app/app");
    assert.equal(existsSync(appBin), true);
    // FACTOR=3, EXTRA_VAL=1 (from oziroot.mjs setDefault) => scale(4)=13, scale(5)=16
    assert.equal(
      execFileSync(appBin, [], { encoding: "utf8" }).trim(),
      "res=13,16",
    );

    // Run nested target app:appTest directly (auto-loads oziroot.mjs defaults)
    const testOut = execFileSync(
      process.execPath,
      [CLI_BIN, "make", "app:appTest"],
      { cwd: CPP_FIXTURE_DIR, encoding: "utf8" },
    );
    assert.match(testOut, /Built app:appTest/);
    assert.match(testOut, /test ok/);
  });

  it("removes stale object members from .a archive when srcs shrinks", async () => {
    const workDir = cloneCppFixture();
    const mathDir = join(workDir, "math");
    const extraSrc = join(mathDir, "extra.cpp");
    writeFileSync(extraSrc, "int extra_fn() { return 9; }\n");

    const mathCtx = sourceDirContext(mathDir);
    const commonHdr = join(workDir, "common");

    const libWithTwo = await cppLibrary(mathCtx, "shrink", {
      hdrs: ["math.h"],
      srcs: ["math.cpp", "extra.cpp"],
      deps: [{ cflags: [`-I${commonHdr}`], ldflags: [] }],
    });
    const membersBefore = execFileSync("ar", ["t", libWithTwo.lib], {
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    assert.deepEqual(membersBefore.sort(), ["extra.o", "math.o"]);

    beginBuildPass();
    const libWithOne = await cppLibrary(mathCtx, "shrink", {
      hdrs: ["math.h"],
      srcs: ["math.cpp"],
      deps: [{ cflags: [`-I${commonHdr}`], ldflags: [] }],
    });
    const membersAfter = execFileSync("ar", ["t", libWithOne.lib], {
      encoding: "utf8",
    })
      .trim()
      .split("\n");
    assert.deepEqual(membersAfter, ["math.o"]);
  });

  it("caches outputs and rebuilds incrementally on header or cpp.flags changes", async () => {
    const workDir = cloneCppFixture();
    const rootMod = await import(
      pathToFileURL(join(workDir, "oziroot.mjs")).href
    );
    const rootCtx = sourceDirContext(workDir);
    const mathCtx = sourceDirContext(join(workDir, "math"));
    const fmtCtx = sourceDirContext(join(workDir, "fmt"));

    // First build of the diamond graph
    const app1 = await rootMod.app();
    assert.equal(
      execFileSync(app1.bin, [], { encoding: "utf8" }).trim(),
      "res=13,16",
    );

    const mathObj = mathCtx.resolveOutputPath("math.o");
    const fmtObj = fmtCtx.resolveOutputPath("fmt.o");
    const mathObjMtime1 = statSync(mathObj).mtimeMs;
    const fmtObjMtime1 = statSync(fmtObj).mtimeMs;
    const binMtime1 = statSync(app1.bin).mtimeMs;

    // Second pass with no changes -> full disk cache hit
    beginBuildPass();
    await rootMod.app();
    assert.equal(statSync(mathObj).mtimeMs, mathObjMtime1);
    assert.equal(statSync(fmtObj).mtimeMs, fmtObjMtime1);
    assert.equal(statSync(app1.bin).mtimeMs, binMtime1);

    // Edit transitive header common/defs.h (FACTOR 3 -> 10) -> rebuilds math & relinks app
    const defsPath = join(workDir, "common/defs.h");
    writeFileSync(
      defsPath,
      readFileSync(defsPath, "utf8").replace("FACTOR = 3", "FACTOR = 10"),
    );
    beginBuildPass();
    const app2 = await rootMod.app();
    // FACTOR=10, EXTRA_VAL=1 => scale(4)=41, scale(5)=51
    assert.equal(
      execFileSync(app2.bin, [], { encoding: "utf8" }).trim(),
      "res=41,51",
    );

    // Override cpp.flags via config -> recompiles math with EXTRA_VAL=5
    rootCtx.config.set("cpp.flags", ["-DEXTRA_VAL=5"]);
    beginBuildPass();
    const app3 = await rootMod.app();
    // FACTOR=10, EXTRA_VAL=5 => scale(4)=45, scale(5)=55
    assert.equal(
      execFileSync(app3.bin, [], { encoding: "utf8" }).trim(),
      "res=45,55",
    );
  });

  it("updates cppTest runtime data files and fails when test exits non-zero", async () => {
    const workDir = cloneCppFixture();
    const rootMod = await import(
      pathToFileURL(join(workDir, "oziroot.mjs")).href
    );
    const appCtx = sourceDirContext(join(workDir, "app"));

    const testBin = await rootMod.appTest();
    assert.equal(existsSync(testBin.bin), true);
    assert.equal(
      readFileSync(appCtx.resolveOutputPath("fixture.txt"), "utf8").trim(),
      "PASS_TOKEN",
    );

    // Mutate fixture.txt -> cppTest copies updated file and rejects on non-zero exit
    writeFileSync(join(workDir, "app/fixture.txt"), "FAIL_TOKEN\n");
    beginBuildPass();
    await assert.rejects(() => rootMod.appTest(), /exited with exit code 1/);
    assert.equal(
      readFileSync(appCtx.resolveOutputPath("fixture.txt"), "utf8").trim(),
      "FAIL_TOKEN",
    );
  });

  it("logs compiler errors and recovers cleanly after fixing math/math.cpp", async () => {
    const workDir = cloneCppFixture();
    const rootMod = await import(
      pathToFileURL(join(workDir, "oziroot.mjs")).href
    );
    const mathSrcPath = join(workDir, "math/math.cpp");
    const originalSrc = readFileSync(mathSrcPath, "utf8");

    writeFileSync(
      mathSrcPath,
      originalSrc.replace("return x * FACTOR + EXTRA_VAL;", "return undeclared_symbol;"),
    );

    await assert.rejects(() => rootMod.mathLib(), /exited with exit code/);

    const logFile = join(workDir, ".ozibuild/logs/math/math.o.log");
    assert.equal(existsSync(logFile), true);
    assert.match(readFileSync(logFile, "utf8"), /undeclared_symbol/);

    // Restore valid C++ source and rebuild -> succeeds cleanly
    writeFileSync(mathSrcPath, originalSrc);
    const lib = await rootMod.mathLib();
    assert.equal(existsSync(lib.lib), true);
  });

  it("watches leaf C++ sources and headers without watching generated .o/.a/binary", async () => {
    const workDir = cloneCppFixture();
    const rootMod = await import(
      pathToFileURL(join(workDir, "oziroot.mjs")).href
    );
    const mathCtx = sourceDirContext(join(workDir, "math"));
    const appCtx = sourceDirContext(join(workDir, "app"));

    const defsHdr = join(workDir, "common/defs.h");
    const mathSrc = join(workDir, "math/math.cpp");
    const mainSrc = join(workDir, "app/main.cpp");

    let builds = 0;
    let resolveSecond;
    const secondDone = new Promise((res) => {
      resolveSecond = res;
    });

    const manager = new CliWatchManager(
      [{ label: ":app", fn: () => rootMod.app() }],
      {
        debounceMs: 50,
        onBuildComplete: () => {
          builds++;
          if (builds === 2) {
            resolveSecond();
          }
        },
      },
    );

    try {
      await manager.runBuild();
      assert.equal(builds, 1);

      const appBin = appCtx.resolveOutputPath("app");
      assert.equal(
        execFileSync(appBin, [], { encoding: "utf8" }).trim(),
        "res=13,16",
      );

      // Source & header files are watched; generated artifacts are NOT watched
      assert.equal(manager.watchers.has(defsHdr), true);
      assert.equal(manager.watchers.has(mathSrc), true);
      assert.equal(manager.watchers.has(mainSrc), true);
      assert.equal(
        manager.watchers.has(mathCtx.resolveOutputPath("math.o")),
        false,
      );
      assert.equal(
        manager.watchers.has(mathCtx.resolveOutputPath("libmath.a")),
        false,
      );
      assert.equal(manager.watchers.has(appBin), false);

      // Edit common/defs.h -> triggers automatic watch rebuild
      writeFileSync(
        defsHdr,
        readFileSync(defsHdr, "utf8").replace("FACTOR = 3", "FACTOR = 7"),
      );
      await Promise.race([
        secondDone,
        new Promise((_, rej) =>
          setTimeout(
            () => rej(new Error("Timed out waiting for C++ watch rebuild")),
            5000,
          ),
        ),
      ]);

      await new Promise((r) => setTimeout(r, 250));
      assert.equal(builds, 2);
      // FACTOR=7, EXTRA_VAL=1 => scale(4)=29, scale(5)=36
      assert.equal(
        execFileSync(appBin, [], { encoding: "utf8" }).trim(),
        "res=29,36",
      );
    } finally {
      manager.close();
    }
  });

  it("dumps root default cpp.flags with CLI --dump-config=defaults on nested target", () => {
    const workDir = cloneCppFixture();
    const out = execFileSync(
      process.execPath,
      [CLI_BIN, "make", "--dump-config=defaults", "app:app"],
      { cwd: workDir, encoding: "utf8" },
    );
    assert.match(out, /Built app:app/);

    const dumpedCfg = JSON.parse(
      readFileSync(join(workDir, ".ozibuild/config.json"), "utf8"),
    );
    assert.deepEqual(dumpedCfg.cpp.flags, ["-DEXTRA_VAL=1"]);
  });
});

describe("C++ ecosystem helpers (syslib, cmake, autotools, vcpkg, sys/git)", () => {
  it("checks binaries and commands with requireBin and requireCmd", async () => {
    const ctx = sourceDirContext(CPP_FIXTURE_DIR);

    const gppPath = await requireBin(ctx, "g++");
    assert.match(gppPath.trim(), /g\+\+/);

    await assert.rejects(
      () => requireBin(ctx, "nonexistent_ozibuild_tool_xyz", "install it"),
      /Required binary/,
    );

    await requireCmd(ctx, ["true"]);
    await assert.rejects(
      () => requireCmd(ctx, ["false"]),
      /Required command failed/,
    );
  });

  it("clones test/cpp/cmake_sample via @ozibuild/sys git and builds it with cmakeGitLib", async () => {
    const srcRepo = createTempDir("ozibuild-cmake-repo-");
    cpSync(join(CPP_FIXTURE_DIR, "cmake_sample"), srcRepo, { recursive: true });

    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    execFileSync("git", ["init"], { cwd: srcRepo, env: gitEnv, stdio: "pipe" });
    execFileSync("git", ["add", "."], { cwd: srcRepo, env: gitEnv, stdio: "pipe" });
    execFileSync("git", ["commit", "-m", "init"], {
      cwd: srcRepo,
      env: gitEnv,
      stdio: "pipe",
    });

    const workDir = cloneCppFixture();
    const ctx = sourceDirContext(workDir);

    const clonedDir = await git(ctx, "cloned_repo", { url: srcRepo });
    assert.equal(existsSync(join(clonedDir, "CMakeLists.txt")), true);

    const builtRepoDir = await cmakeGitLib(ctx, "tiny_cmake_lib", {
      gitUrl: srcRepo,
      cmakeDefs: { GREET_NUM: 77 },
      makeTargets: ["tiny_bin"],
    });
    const builtBin = join(builtRepoDir, "build", "tiny_bin");
    assert.equal(existsSync(builtBin), true);
    assert.equal(
      execFileSync(builtBin, [], { encoding: "utf8" }).trim(),
      "cmake:77",
    );
  });

  it("builds and cleans materialized autotools_sample via CLI", () => {
    const workDir = cloneCppFixture();
    const out = execFileSync(
      process.execPath,
      [CLI_BIN, "make", ":autotoolsApp"],
      { cwd: workDir, encoding: "utf8" },
    );
    assert.match(out, /Built :autotoolsApp/);

    const sampleDir = join(workDir, "autotools_sample");
    assert.equal(
      readFileSync(join(sampleDir, "config.args"), "utf8").trim(),
      "CONFIG_ARGS=--prefix=/opt/test --shared",
    );
    assert.equal(
      execFileSync(join(sampleDir, "tool"), [], { encoding: "utf8" }).trim(),
      "autotools-ok",
    );

    const cleanOut = execFileSync(
      process.execPath,
      [CLI_BIN, "make", "autotools_sample:clean"],
      { cwd: workDir, encoding: "utf8" },
    );
    assert.match(cleanOut, /Built autotools_sample:clean/);
    assert.equal(existsSync(join(sampleDir, "Makefile")), false);
    assert.equal(existsSync(join(sampleDir, "config.args")), false);
    assert.equal(existsSync(join(sampleDir, "tool")), false);
  });

  it("resolves vcpkgCustomLib and vcpkgHeaderLib with Dep<VcpkgRoot> functions and promises", async () => {
    const ctx = sourceDirContext(CPP_FIXTURE_DIR);
    const mockVcpkg = async () => ({
      dir: "/mock/vcpkg_installed",
      system: "/mock/vcpkg_installed/x64-linux",
    });

    const hdrLib = await vcpkgHeaderLib(ctx, mockVcpkg, "include/fmt/core.h");
    assert.deepEqual(hdrLib.hdrs, [
      "/mock/vcpkg_installed/x64-linux/include/fmt/core.h",
    ]);
    assert.deepEqual(hdrLib.cflags, [
      "-I/mock/vcpkg_installed/x64-linux/include/fmt",
    ]);

    const customLib = await vcpkgCustomLib(ctx, mockVcpkg(), {
      includes: ["include"],
      cflags: ["-DFOO=1"],
      ldflags: ["-lfoo"],
    });
    assert.deepEqual(customLib.cflags, [
      "-DFOO=1",
      "-I/mock/vcpkg_installed/x64-linux/include",
    ]);
    assert.deepEqual(customLib.ldflags, ["-lfoo"]);
  });
});

describe("Concurrent multi-target deduplication and caching (cpp & vcpkg)", () => {
  it("launches shared cpp targets only once when multiple make targets are invoked together", () => {
    const workDir = cloneCppFixture();
    const out = execFileSync(
      process.execPath,
      [CLI_BIN, "make", ":app", ":appTest", ":fmtLib", ":mathLib"],
      { cwd: workDir, encoding: "utf8" },
    );
    assert.match(out, /Built :app :appTest :fmtLib :mathLib/);

    const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");
    const cleanOut = stripAnsi(out);
    const countMatches = (text, pattern) => (text.match(pattern) || []).length;
    assert.equal(countMatches(cleanOut, /math\/math\.o: \.\.\./g), 1);
    assert.equal(countMatches(cleanOut, /math\/libmath\.a: \.\.\./g), 1);
    assert.equal(countMatches(cleanOut, /fmt\/fmt\.o: \.\.\./g), 1);
    assert.equal(countMatches(cleanOut, /fmt\/libfmt\.a: \.\.\./g), 1);
    assert.equal(countMatches(cleanOut, /app\/app: \.\.\./g), 1);
    assert.equal(countMatches(cleanOut, /app\/app_test: \.\.\./g), 1);

    // Second CLI invocation hits disk cache for all compiled artifacts
    const out2 = stripAnsi(
      execFileSync(
        process.execPath,
        [CLI_BIN, "make", ":app", ":fmtLib", ":mathLib"],
        { cwd: workDir, encoding: "utf8" },
      ),
    );
    assert.equal(countMatches(out2, /math\/math\.o: \.\.\./g), 0);
    assert.equal(countMatches(out2, /math\/libmath\.a: \.\.\./g), 0);
    assert.equal(countMatches(out2, /app\/app: \.\.\./g), 0);
    assert.equal(countMatches(out2, /math\/math\.o: cached/g), 1);
    assert.equal(countMatches(out2, /app\/app: cached/g), 1);
  });

  it("deduplicates and caches vcpkgInstall and vcpkgPkgConfig across concurrent targets", async () => {
    const workDir = cloneCppFixture();
    const binDir = createTempDir("ozibuild-fake-vcpkg-");
    const vcpkgCountFile = join(binDir, "vcpkg.count");
    const pkgConfigCountFile = join(binDir, "pkgconfig.count");
    writeFileSync(vcpkgCountFile, "");
    writeFileSync(pkgConfigCountFile, "");
    writeFileSync(
      join(workDir, "vcpkg.json"),
      JSON.stringify({ name: "demo", version: "1.0.0" }),
    );

    // Fake vcpkg script: increments count, creates x64-linux/lib/pkgconfig/demo.pc
    const fakeVcpkg = join(binDir, "vcpkg");
    writeFileSync(
      fakeVcpkg,
      `#!/bin/sh
echo 1 >> "${vcpkgCountFile}"
install_root=""
while [ $# -gt 0 ]; do
  if [ "$1" = "--x-install-root" ]; then
    install_root="$2"
    shift 2
  else
    shift
  fi
done
mkdir -p "$install_root/x64-linux/lib/pkgconfig"
ver=$(cat vcpkg.json)
echo "Name: demo" > "$install_root/x64-linux/lib/pkgconfig/demo.pc"
echo "Version: $ver" >> "$install_root/x64-linux/lib/pkgconfig/demo.pc"
`,
    );
    chmodSync(fakeVcpkg, 0o755);

    // Fake pkg-config script: increments count and returns flags based on demo.pc
    const fakePkgConfig = join(binDir, "pkg-config");
    writeFileSync(
      fakePkgConfig,
      `#!/bin/sh
echo 1 >> "${pkgConfigCountFile}"
mode="$1"
mod="$2"
if [ "$mode" = "--cflags" ]; then
  if [ -n "$PKG_CONFIG_PATH" ] && grep -q "2.0.0" "\${PKG_CONFIG_PATH%%:*}/demo.pc" 2>/dev/null; then
    echo "-I/demo/v2/include"
  else
    echo "-I/demo/v1/include"
  fi
elif [ "$mode" = "--libs" ]; then
  echo "-L/demo/lib -l$mod"
fi
`,
    );
    chmodSync(fakePkgConfig, 0o755);

    const origPath = process.env.PATH;
    process.env.PATH = `${binDir}:${origPath}`;
    try {
      const ctx = sourceDirContext(workDir);
      const mathCtx = sourceDirContext(join(workDir, "math"));
      const fmtCtx = sourceDirContext(join(workDir, "fmt"));
      const appCtx = sourceDirContext(join(workDir, "app"));
      const getVcpkg = () => vcpkgInstall(ctx);

      // Launch 3 concurrent targets across DIFFERENT subdirectories referencing vcpkgInstall and vcpkgPkgConfig
      const results = await Promise.all([
        vcpkgPkgConfig(mathCtx, getVcpkg, "demo"),
        vcpkgPkgConfig(fmtCtx, getVcpkg, "demo"),
        vcpkgPkgConfig(appCtx, getVcpkg, "demo"),
      ]);
      for (const lib of results) {
        assert.deepEqual(lib.cflags, ["-I/demo/v1/include"]);
        assert.deepEqual(lib.ldflags, ["-L/demo/lib", "-ldemo"]);
      }

      const vcpkgRuns1 = readFileSync(vcpkgCountFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean).length;
      const pkgConfigRuns1 = readFileSync(pkgConfigCountFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean).length;
      assert.equal(vcpkgRuns1, 1);
      assert.equal(pkgConfigRuns1, 2); // 1x --cflags + 1x --libs across all subdirs

      // Second build pass with unchanged vcpkg.json -> full disk cache hit
      beginBuildPass();
      const cachedResults = await Promise.all([
        vcpkgPkgConfig(mathCtx, getVcpkg, "demo"),
        vcpkgPkgConfig(appCtx, getVcpkg, "demo"),
      ]);
      assert.deepEqual(cachedResults[0].cflags, ["-I/demo/v1/include"]);
      const vcpkgRuns2 = readFileSync(vcpkgCountFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean).length;
      const pkgConfigRuns2 = readFileSync(pkgConfigCountFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean).length;
      assert.equal(vcpkgRuns2, 1);
      assert.equal(pkgConfigRuns2, 2);

      // Update vcpkg.json -> invalidates both vcpkgInstall and vcpkgPkgConfig
      writeFileSync(
        join(workDir, "vcpkg.json"),
        JSON.stringify({ name: "demo", version: "2.0.0" }),
      );
      beginBuildPass();
      const updated = await vcpkgPkgConfig(appCtx, getVcpkg, "demo");
      assert.deepEqual(updated.cflags, ["-I/demo/v2/include"]);
      const vcpkgRuns3 = readFileSync(vcpkgCountFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean).length;
      const pkgConfigRuns3 = readFileSync(pkgConfigCountFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean).length;
      assert.equal(vcpkgRuns3, 2);
      assert.equal(pkgConfigRuns3, 4);
    } finally {
      process.env.PATH = origPath;
    }
  });

  it("deduplicates requireBin, requireCmd, and caches pkgConfig across concurrent targets", async () => {
    const workDir = cloneCppFixture();
    const binDir = createTempDir("ozibuild-fake-syslib-");
    const cmdCountFile = join(binDir, "cmd.count");
    const pkgCountFile = join(binDir, "pkg.count");
    writeFileSync(cmdCountFile, "");
    writeFileSync(pkgCountFile, "");

    const fakeCheck = join(binDir, "ozi_check_tool");
    writeFileSync(
      fakeCheck,
      `#!/bin/sh
echo 1 >> "${cmdCountFile}"
echo "checked-ok"
`,
    );
    chmodSync(fakeCheck, 0o755);

    const fakePkgConfig = join(binDir, "pkg-config");
    writeFileSync(
      fakePkgConfig,
      `#!/bin/sh
echo 1 >> "${pkgCountFile}"
if [ "$1" = "--cflags" ]; then
  echo "-I/sys/inc"
else
  echo "-lsysmod"
fi
`,
    );
    chmodSync(fakePkgConfig, 0o755);

    const origPath = process.env.PATH;
    process.env.PATH = `${binDir}:${origPath}`;
    try {
      const ctx = sourceDirContext(workDir);
      const [c1, c2, c3] = await Promise.all([
        requireCmd(ctx, ["ozi_check_tool"]),
        requireCmd(ctx, ["ozi_check_tool"]),
        requireCmd(ctx, ["ozi_check_tool"]),
      ]);
      assert.equal(c1.trim(), "checked-ok");
      assert.equal(c2.trim(), "checked-ok");
      assert.equal(c3.trim(), "checked-ok");
      assert.equal(
        readFileSync(cmdCountFile, "utf8").trim().split("\n").filter(Boolean)
          .length,
        1,
      );

      const [b1, b2] = await Promise.all([
        requireBin(ctx, "ozi_check_tool"),
        requireBin(ctx, "ozi_check_tool"),
      ]);
      assert.match(b1.trim(), /ozi_check_tool/);
      assert.equal(b1, b2);

      const mathCtx = sourceDirContext(join(workDir, "math"));
      const fmtCtx = sourceDirContext(join(workDir, "fmt"));
      const appCtx = sourceDirContext(join(workDir, "app"));
      const [p1, p2, p3] = await Promise.all([
        pkgConfig(mathCtx, "sysmod"),
        pkgConfig(fmtCtx, "sysmod"),
        pkgConfig(appCtx, "sysmod"),
      ]);
      assert.deepEqual(p1, { cflags: ["-I/sys/inc"], ldflags: ["-lsysmod"] });
      assert.deepEqual(p2, p1);
      assert.deepEqual(p3, p1);
      assert.equal(
        readFileSync(pkgCountFile, "utf8").trim().split("\n").filter(Boolean)
          .length,
        2,
      );

      // Next build pass hits disk cache for pkgConfig even from another subdir
      beginBuildPass();
      const p4 = await pkgConfig(ctx, "sysmod");
      assert.deepEqual(p4, p1);
      assert.equal(
        readFileSync(pkgCountFile, "utf8").trim().split("\n").filter(Boolean)
          .length,
        2,
      );
    } finally {
      process.env.PATH = origPath;
    }
  });

  it("deduplicates concurrent cmakeGitLib targets and caches cmake configure across passes", async () => {
    const srcRepo = createTempDir("ozibuild-cmake-conc-");
    cpSync(join(CPP_FIXTURE_DIR, "cmake_sample"), srcRepo, { recursive: true });
    const gitEnv = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    execFileSync("git", ["init"], { cwd: srcRepo, env: gitEnv, stdio: "pipe" });
    execFileSync("git", ["add", "."], { cwd: srcRepo, env: gitEnv, stdio: "pipe" });
    execFileSync("git", ["commit", "-m", "init"], {
      cwd: srcRepo,
      env: gitEnv,
      stdio: "pipe",
    });

    const workDir = cloneCppFixture();
    const ctx = sourceDirContext(workDir);
    const buildCmake = () =>
      cmakeGitLib(ctx, "conc_cmake_lib", {
        gitUrl: srcRepo,
        cmakeDefs: { GREET_NUM: 55 },
        makeTargets: ["tiny_bin"],
      });

    // Launch two concurrent targets depending on the same cmakeGitLib
    const [dir1, dir2] = await Promise.all([buildCmake(), buildCmake()]);
    assert.equal(dir1, dir2);
    const cacheFile = join(dir1, "build", "CMakeCache.txt");
    assert.equal(existsSync(cacheFile), true);
    const mtime1 = statSync(cacheFile).mtimeMs;

    // Next pass reuses cached CMakeCache.txt without re-running cmake configure
    beginBuildPass();
    await buildCmake();
    assert.equal(statSync(cacheFile).mtimeMs, mtime1);
  });
});
