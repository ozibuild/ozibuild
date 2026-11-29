import { sourceDirContext } from "@ozibuild/core";
import { cppHeadersLibrary } from "@ozibuild/cpp";

const ctx = sourceDirContext(import.meta.dirname);

export async function commonHeaders() {
  return cppHeadersLibrary(ctx, {
    include: ".",
    hdrs: ["defs.h"],
  });
}
