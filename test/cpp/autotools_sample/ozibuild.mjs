import { rmSync } from "node:fs";
import { join } from "node:path";
import { make, sourceDirContext } from "@ozibuild/core";
import { make as cppMake } from "@ozibuild/cpp";

const ctx = sourceDirContext(import.meta.dirname);

export async function autotoolsApp() {
  return cppMake(ctx, "autotools_sample", {
    dir: ctx.absolutePath,
    configure: { prefix: "/opt/test", shared: true },
    targets: ["all"],
  });
}

export async function clean() {
  await make(ctx, {
    output: { label: "clean autotools_sample" },
    builder: () => {
      for (const file of ["Makefile", "config.args", "tool"]) {
        rmSync(join(ctx.absolutePath, file), { force: true });
      }
    },
  });
}
