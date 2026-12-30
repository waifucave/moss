// Another of the person's environments' screens in MOSS (the owner's ruling: remote control is built in): MOSS Code's own view of it (`ScreenView`,
// the screen-view plugin's), over MOSS's bridge, so both apps have the same list, words, bar and pointer. The window keeps one, whichever bot is
// open: it is drawn into an element of its own, and the side panel's Screen tab (`HostSlot`) holds that element, so changing bots moves the
// running view and starts nothing again. Closing the tab ends the session on both computers.
import { useLayoutEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import { ScreenView, type ScreenSources } from "../../../../../plugins/moss/plugins/screen-view/client/ScreenView";
import type { RemoteScreenPort } from "@waifucave/moss-plugin-sdk/screen-viewer";
import { remoteScreenPort, startRemoteView, type RemoteViewHooks } from "@waifucave/moss-plugin-sdk/screen-viewer";

/** This window's way to the person's other environments' screens, for the view both apps have. */
export function screenSources(port: RemoteScreenPort | undefined): ScreenSources | undefined {
  return port === undefined ? undefined : {
    computers: () => port.environments(),
    start: (computer, display, hooks, main) => startRemoteView(port, computer, display, hooks, main),
  };
}

export function EnvironmentScreen(props: { host: HTMLElement; hidden?: boolean; pick?: { computer: string; n: number }; port?: RemoteScreenPort; hooks?: Partial<RemoteViewHooks> }) {
  const port = props.port ?? remoteScreenPort(window.moss ?? {});
  const sources = useMemo(() => screenSources(port), [port]);
  return createPortal(<ScreenView sources={sources} hidden={props.hidden ?? false} {...(props.pick !== undefined ? { pick: props.pick } : {})} {...(props.hooks !== undefined ? { hooks: props.hooks } : {})} />, props.host);
}

/** Where the view's element stands while its tab is drawn. What it holds of the keyboard is let go before it moves. */
export function HostSlot({ host }: { host: HTMLElement }) {
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    slot.current?.appendChild(host);
    return () => {
      const held = document.activeElement;
      if (held instanceof HTMLElement && host.contains(held)) held.blur();
      host.remove();
    };
  }, [host]);
  return <div ref={slot} className="environment-screen" />;
}
