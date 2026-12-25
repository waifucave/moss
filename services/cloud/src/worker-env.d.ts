// Types `env` and `exports` from "cloudflare:workers" (and the test helpers) for this Worker.
import type { Env as CloudEnv } from "./env";

declare global {
  namespace Cloudflare {
    interface Env extends CloudEnv {
      /** Test-only: the private half of the test account service's signing key (vitest.config.ts). */
      TEST_SIGNING_KEYS?: string;
    }
    interface GlobalProps {
      mainModule: typeof import("./index");
      durableNamespaces: "AccountUseDO" | "AllUseDO";
    }
  }
}

export {};
