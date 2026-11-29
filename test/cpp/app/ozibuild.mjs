import { sourceDirContext } from "@ozibuild/core";
import { cppBinary, cppTest } from "@ozibuild/cpp";
import { fmtLib } from "../fmt/ozibuild.mjs";
import { mathLib } from "../math/ozibuild.mjs";

const ctx = sourceDirContext(import.meta.dirname);

export async function app() {
  return cppBinary(ctx, "app", {
    srcs: ["main.cpp"],
    deps: [fmtLib, mathLib()],
  });
}

export async function appTest() {
  return cppTest(ctx, "app_test", {
    srcs: ["app_test.cpp"],
    deps: [mathLib],
    data: ["fixture.txt"],
  });
}
