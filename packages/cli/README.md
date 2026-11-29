---
title: ozibuild CLI
group: Overview
---

**ozibuild** is a command-line tool designed to build anything using organized scripts.
It provides commands for building targets, managing configuration, and shell completion.

### Commands

- **make** (default): Builds the specified targets. Supports `--watch` to continuously rebuild when source dependencies change.
  ```sh
  ozibuild make <targets>
  ozibuild <targets>
  ozibuild make --watch <targets>
  ozibuild --watch <targets>
  ```

- **config**: Updates persisted configuration in `.ozibuild/config.json`.
  ```sh
  ozibuild config --set key:value --reset other.key
  ozibuild config --merge-config path/to/config.json
  ozibuild config --config path/to/config.json
  ```

- **version**: Prints the version information of ozibuild.
  ```sh
  ozibuild version
  ```

- **complete**: Provides available completions for shell completion (used internally by the shell).
  ```sh
  ozibuild complete <cword> <words...>
  ```

### Flags

- **--help**: Shows usage information and exits.
- **--watch**: Continuously rebuilds targets when leaf source dependencies change (`make` only).
- **--dump-config=keys|defaults**: Persists queried config keys or defaults after building (`make` only).
- **--outdir \<dir\>**: Sets the output directory (`config` only).
- **--config \<path\>**: Replaces all config settings from the given JSON file (`config` only).
- **--merge-config \<path\>**: Merges config settings from the given JSON file (`config` only).
- **--set \<key:value\>**: Sets a config option, repeatable (`config` only).
- **--reset \<key\>**: Removes a config option and its children, repeatable (`config` only).

### Usage Examples

1. Build a target:
   ```sh
   ozibuild make :my_target
   ozibuild :my_target
   ```

2. Watch and rebuild a target on source changes:
   ```sh
   ozibuild --watch :my_target
   ozibuild make --watch subdir:my_target
   ```

3. Configure a custom output directory and dump default config keys:
   ```sh
   ozibuild config --outdir build/out
   ozibuild make --dump-config=defaults :my_target
   ```

4. Update configuration:
   ```sh
   ozibuild config --set cpp.flags:-O2 --merge-config defaults.json
   ```

### Shell Completion

ozibuild includes support for shell completion. To enable it, source the `ozibuild_complete.sh` script in your shell configuration file (e.g., `.bashrc`, `.zshrc`):
```sh
source $(which ozibuild_complete.sh)
```

This provides autocompletion suggestions for commands, flags, directories, scripts, and exported target functions.
