import { sourceDirContext } from "@ozibuild/core";
import { cppHeadersLibrary, cppLibrary } from "@ozibuild/cpp";
import { commonHeaders } from "../common/ozibuild.mjs";

const ctx = sourceDirContext(import.meta.dirname);

export async function mathHeaders() {
  return cppHeadersLibrary(ctx, {
    include: ".",
    hdrs: ["math.h"],
    deps: [commonHeaders],
  });
}

export async function mathLib() {
  return cppLibrary(ctx, "math", {
    hdrs: ["math.h"],
    srcs: ["math.cpp"],
    deps: [mathHeaders, commonHeaders()],
  });
}
