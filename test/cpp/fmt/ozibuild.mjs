import { sourceDirContext } from "@ozibuild/core";
import { cppHeadersLibrary, cppLibrary } from "@ozibuild/cpp";
import { mathLib } from "../math/ozibuild.mjs";

const ctx = sourceDirContext(import.meta.dirname);

export async function fmtHeaders() {
  return cppHeadersLibrary(ctx, {
    include: ".",
    hdrs: ["fmt.h"],
  });
}

export async function fmtLib() {
  return cppLibrary(ctx, "fmt", {
    hdrs: ["fmt.h"],
    srcs: ["fmt.cpp"],
    deps: [fmtHeaders, mathLib],
  });
}
