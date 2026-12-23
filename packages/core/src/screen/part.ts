// MOSS Screen as the app other parts of MOSS run in (`helper.part` in a plugin's manifest, registry/plugin-helper.ts): where it is, whether macOS lets it
// do what a part needs, and when its permission window opens and closes. The window is the screen host's; a program without the screen's doors (no device
// links) has none, and a part then starts and says itself what it is not allowed.
import { existsSync } from "node:fs";
import { posix } from "node:path";
import type { HelperApp } from "../registry/plugin-helper";
import { bundledScreenBinary } from "./binary";
import type { ScreenHost } from "./host";

export function screenPartApp(host: () => ScreenHost | undefined, o: { binary?: () => string; exists?: (path: string) => boolean } = {}): HelperApp {
  const watchers = new Set<(open: boolean) => void>();
  let watched: ScreenHost | undefined;
  return {
    path() {
      const binary = (o.binary ?? (() => bundledScreenBinary({ platform: "darwin" })))();
      return (o.exists ?? existsSync)(binary) ? posix.dirname(posix.dirname(posix.dirname(binary))) : undefined;
    },
    async allowed(before) {
      const h = host();
      if (h === undefined) return true;
      // The host is made after the plugins' helpers are: heard from the first part on, and before that there is nothing to stop.
      if (watched !== h) {
        watched = h;
        h.watchGuide((open) => { for (const fn of [...watchers]) fn(open); });
      }
      return h.partAllowed(before);
    },
    watch(fn) {
      watchers.add(fn);
      return () => { watchers.delete(fn); };
    },
  };
}
