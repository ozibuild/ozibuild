import { sourceDirContext } from "@ozibuild/core";
export { app, appTest } from "./app/ozibuild.mjs";
export {
  autotoolsApp,
  clean as autotoolsClean,
} from "./autotools_sample/ozibuild.mjs";
export { fmtLib } from "./fmt/ozibuild.mjs";
export { mathLib } from "./math/ozibuild.mjs";

const ctx = sourceDirContext(import.meta.dirname);
ctx.config.setDefault("cpp.flags", ["-DEXTRA_VAL=1"]);
