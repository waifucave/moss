// The engine's "not yet" on its way to a page: a call for a side of the engine that is still starting fails with the code `not_yet`, and a page's
// SDK asks again (packages/plugin-sdk/src/ui). Electron hands a page an error's name and message only, so the code goes as the name.
import { NOT_YET_ERROR } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { RpcCallError } from "../protocol/client";

/** A failed call as the page gets it: one the engine couldn't take yet under its name, any other as it is. */
export function forPage(err: unknown): unknown {
  if (!(err instanceof RpcCallError) || (err.data as { code?: unknown } | null | undefined)?.code !== "not_yet") return err;
  return Object.assign(new Error(err.message), { name: NOT_YET_ERROR });
}
