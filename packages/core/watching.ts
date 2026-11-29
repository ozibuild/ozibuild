export interface Watcher {
  /** Tracks a build target (file/dir/key) and its resolved file/dir dependencies. */
  track(target: string, deps: string[]): void;
}

declare global {
  var watcher: Watcher | undefined;
}

/** Registers the active watcher for tracking build dependencies. */
export function setWatcher(watcher: Watcher): boolean {
  if (globalThis.watcher == null) {
    globalThis.watcher = watcher;
    return true;
  }
  return false;
}

/** Stops tracking dependencies through the given watcher.
 *
 * @param watcher for which ozibuild should stop tracking
 * @returns `false` if the given watcher was not active.
 */
export function resetWatcher(watcher: Watcher): boolean {
  if (globalThis.watcher === watcher) {
    globalThis.watcher = undefined;
    return true;
  }
  return false;
}

/** During a build, notifies the active watcher of a target and its dependencies. */
export function notifyWatcher(target: string, deps: string[]) {
  if (globalThis.watcher != null) {
    globalThis.watcher.track(target, deps);
  }
}
