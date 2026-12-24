// MOSS Code's Screen panel: the shared view (`ScreenView`) over the plugin API (the owner's ruling: remote control is built in, and a plugin may
// restyle it, the way the Browser panel is built). The computers are `computers.read`, the sessions the app's door for parts and the API's streams.
import { usePluginApi, useCore } from "@waifucave/moss-plugin-sdk/ui";
import { useMemo } from "react";
import { ScreenView, type ScreenSources } from "./ScreenView";
import { startSession, type SessionHooks } from "./session";
import type { Environment, ScreenEntryProps } from "./types";

export function ScreenPanel({ props, hooks }: ScreenEntryProps & { hooks?: Partial<SessionHooks> }) {
  const api = usePluginApi();
  const core = useCore();
  const sources = useMemo((): ScreenSources | undefined => {
    const streams = api?.streams;
    if (core === undefined || streams === undefined) return undefined;
    return {
      computers: async () => (await api.computers?.list?.() ?? []) as Environment[],
      near: (computer) => { void Promise.resolve(core.call("screen.remote.displays", { computer })).catch(() => undefined); },
      start: (computer, display, h) => startSession({ core, streams, ...(api.plugin?.id !== undefined ? { plugin: api.plugin.id } : {}) }, computer, display, h),
    };
  }, [api, core]);
  return <ScreenView sources={sources} header={props?.header ?? null} {...(props?.onShown !== undefined ? { onShown: props.onShown } : {})} floating={props?.floating === true} {...(props?.pick !== undefined ? { pick: props.pick } : {})} {...(hooks !== undefined ? { hooks } : {})} />;
}
