// Folder names shared by the engine and its short-lived project workers. Keeping
// these here avoids loading the filesystem and mount services just to name a store.
import { join } from "node:path";
import { linkedRouterSupportsRunHome } from "../runtime-sdk/run-home-linked";

export function sdkHomeFor(home: string): string {
  return join(home, "sdk");
}

export function storeHomeFor(home: string): string {
  return linkedRouterSupportsRunHome() ? sdkHomeFor(home) : home;
}
