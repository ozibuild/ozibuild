---
title: '@ozibuild/core'
group: Packages
category: READMEs
---

## @ozibuild/core

### Context

Source context ({@link core!SourceDirContext}) provides information about source input
files and directories that is used in build transformations, as well as additional
manipulation functions for outputs, configuration, and logging.

Each `ozibuild.mjs` creates a context for its container directory
using {@link core!sourceDirContext} and passes it to build methods:

```js
import { sourceDirContext } from '@ozibuild/core';
const ctx = sourceDirContext(import.meta.dirname);
```

### Root

Root is the closest directory containing a script named `oziroot.{js,mjs,cjs}`.
**ozibuild** creates a `.ozibuild` directory there.\
The structure of the hierarchy used by **ozibuild** is relative to this `root`.

It is possible to have nested roots, e.g. for separating components, for monorepos,
or for dependencies.\
In this case, each source context refers to its enclosing root,
and build executions in the inner root hierarchy are relative to the closest root.

**ozibuild** assumes that each root controls only its hierarchy,
and that an outer root can configure the inner root explicitly,
while any configuration within a root is contained within its hierarchy.

Root context is available through {@link core!SourceDirContext.root}.

### Configuration

Configuration for **ozibuild** build runs is logically a JavaScript object,
stored in `.ozibuild/config.json`, and configuration values are accessed through
{@link core!OzibuildConfig}.

Inside a build script, configuration is accessed through
{@link core!SourceDirContext.config}, and the most common use is to query values using
{@link core!OzibuildConfig.getOptional} and {@link core!OzibuildConfig.getRequired}.

From the command line, configuration is updated using the `config` command
(`--set`, `--reset`, `--config`, `--merge-config`, and `--outdir` are only supported for `config`):

```sh
# Update individual values in config:
ozibuild config --set container.setting:value --set container.setting2:another_value
ozibuild config --reset container.setting # Remove a value and its children
ozibuild config --outdir build/out        # Set output directory

# Update all values from the given file:
ozibuild config --merge-config path/to/config.json # Only replace specified values
ozibuild config --config path/to/config.json # Replace all settings
```

Configuration updates apply to the *root* relative to the current working directory.
To update a config setting in a nested *root*, change directory into that *root*.

Settings used during a build execution can be persisted in `.ozibuild/config.json`:

```sh
# keys - dumps settings with null values ; defaults - dumps settings with default values
ozibuild make --dump-config=keys|defaults <targets>
```

Configuration defaults can also be set programmatically from the build script
through {@link core!OzibuildConfig.setDefault}.\
An explicit default value set programmatically is only effective after `setDefault`
has been invoked and is not persisted (unless using `--dump-config=defaults`),
so any usages of the given setting must happen after `setDefault`.\
Configuration is global per *root*, so it is recommended that `setDefault` is only
invoked from the build script in the *root* directory.

NOTE: **ozibuild** guarantees that build scripts in enclosing *root* directories are always loaded.

To set configuration defaults in nested roots,
use {@link core!SourceDirContext.getChildConfig}.

The order in which configuration settings are applied:

*  Transient CLI overrides (e.g. `--outdir`).
*  User-specified value from `.ozibuild/config.json` / CLI `--set`.
*  Default value from outer/top-level *root* build script.
*  Default value from closest *root* build script.
*  Default value from `getOptional` parameter.

### Make

The foundation of a build system is to produce outputs from inputs using builders.
In JavaScript the most natural mapping for this concept is `async/await` and `Promise`,
which alone is not enough for caching (across runs or when reusing dependencies).

The `make` function is a wrapper that ensures a builder function is invoked at most once
when needed (deduplicating within a build pass and caching across runs on disk). A function
that uses `make` is still a regular `async` function returning a `Promise`, and dependencies
can be passed as explicit entities, strings, promises, or functions returning promises.

```js
export async function genFile1(src) {
  const dst = src + '.gen1';
  await make(ctx, {
    output: { file: dst },
    deps: [{ file: src }],
    builder: (makeContext) => {
      // Generate dst from src
    }
  });
  return dst;
}

export async function genFile2(src) {
  const file1 = await genFile1(src);
  const dst = file1 + '.gen2';
  await make(ctx, {
    output: { file: dst },
    deps: [{ file: file1 }],
    builder: (makeContext) => {
      // Generate dst from file1
    }
  });
  return dst;
}
```

#### Entities & `toEntity`

Framework implementations use explicit typed entities (`{ file }`, `{ dir }`, `{ label }`).
User-facing final methods (`make`, `makeCmd`) also accept strings for convenience, converting
them via {@link core!toEntity}:

1. If the path matches an existing file or directory (resolved from `source`, `output`, or
   either starting with `source` when unspecified), it becomes a file or directory entity.
2. If it contains `/`, it becomes a directory entity (when ending with `/`) or a file entity.
3. If it has a well-known file extension or any 3-character extension, it becomes a file entity.
4. Otherwise, it falls back to a label entity.

#### Running Commands (`makeCmd`, `cmd`, `execCmd`)

`makeCmd` wraps shell command execution in `make`, caching on command binary, arguments,
working directory, environment, stdin, explicit file/dir arguments, and optional extra `deps`.

### Outdir

By default, **ozibuild** provides support to produce output files with a directory
structure mirroring the source hierarchy, rooted in a configurable `outdir` directory.

Default `outdir` is `*root*/.ozibuild/dist`.

The `outdir` can be overridden by setting the `outdir` config setting via
`ozibuild config --outdir <dir>` or `ozibuild config --set outdir:<dir>`.

### Caching

For each task that produces a file or directory output, **ozibuild** keeps a file with metadata
about the inputs and parameters in a hierarchy rooted in `*root*/.ozibuild/cache`.

### Logging

For each task that produces a file or directory output, **ozibuild** saves the task output to
a log file in a hierarchy mirroring the output hierarchy rooted in `*root*/.ozibuild/logs`.
