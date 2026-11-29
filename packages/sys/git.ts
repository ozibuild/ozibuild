import { existsSync } from "node:fs";
import { join } from "node:path";
import { cmd, make, MakeContext, SourceDirContext } from "@ozibuild/core";

/** Clones (or updates) a git repository.
 *
 * @param ctx source context, repository is cloned into {@link SourceDirContext.outputPath}
 * @param repository name of the repository, the output directory name.
 * @param params.url repository url
 * @param params.branch instructs to clone to a certain branch
 * @param params.tag instructs to clone to a certain tag
 * @returns the full path to the directory containing cloned repository
 */
export async function git(
  ctx: SourceDirContext,
  repository: string,
  params: {
    url: string;
    branch?: string;
    tag?: string;
  },
): Promise<string> {
  const cwd = ctx.outputPath(true);
  const dir = join(cwd, repository);
  await make(ctx.root, {
    output: { label: `git:${dir}` },
    params: ["git", params.url, params.branch || "", params.tag || "", dir],
    builder: async (makeContext: MakeContext) => {
      if (existsSync(join(dir, ".git"))) {
        if (params.branch || params.tag) {
          const ref = params.branch || params.tag || "";
          await cmd(makeContext, "git", ["checkout", ref], { cwd: dir });
          await cmd(makeContext, "git", ["pull", "origin", ref], { cwd: dir });
        } else {
          await cmd(makeContext, "git", ["pull"], { cwd: dir });
        }
      } else {
        const args = ["clone", params.url, repository];
        if (params.branch) {
          args.push(`--branch=${params.branch}`);
        }
        await cmd(makeContext, "git", args, { cwd });
      }
    },
  });
  return dir;
}
