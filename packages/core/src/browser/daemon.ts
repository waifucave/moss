// The browser as the daemon puts it together (lane C's or E's composition calls this once at start):
//
//   const browser = startBrowser({ computer, home, app: () => pair.browserPort(), headless: !hasDisplay, emit, ... });
//   ipc.serve("browser.*", (caller, p) => browser.service.<method>(browserCallerOf(caller, toolCall), …));
//   when `browser.proxy` or a bot's LAN setting changes: browser.configure({ proxy, lanBots });
//   fence.deny(browser.filterPorts());  // lane C: the filter's listeners, denied to fenced commands
//   on quit: await browser.shutdown();
//
// On a desktop the tabs live in the app (`app` is the pair's `AppTabPort`); where no app runs at all (a server, a cloud
// computer), in Chrome for Testing's headless shell (`headless/`), whose traffic goes through this process's own
// network filter. A desktop whose app is closed has no browser until the pair starts the app again; it never falls back
// to the headless shell.
import { join } from "node:path";
import type { DeviceRegistry } from "../contracts/device-registry";
import type { BrowserNetworkConfig } from "./contract";
import { HeadlessBrowser, type HeadlessBrowserOptions } from "./headless";
import { bunRun } from "./headless/browser";
import { NetworkFilter } from "./network";
import type { RunCommand } from "./proxy";
import { PeerOwner, processTree } from "./peer-owner";
import { serveBrowserPeers, type BrowserPeers } from "./peers";
import { BrowserService, type AppTabPort, type BrowserEvent, type PersonsBrowserGrants } from "./service";
import type { StreamChunk } from "./contract";
import type { SeenFrame } from "./tab-pictures";

export interface StartBrowserOptions {
  computer: string;
  /** The MOSS home; the headless shell keeps its install and profiles under `<home>/browser/`. */
  home: string;
  /** The app's port while the app is connected (desktops). */
  app?: () => AppTabPort | undefined;
  /** No app runs on this computer at all: tabs live in the headless shell. */
  headless: boolean;
  network?: BrowserNetworkConfig;
  /** The other computers and the link to them. `peers.level` is this computer's own approval level, which judges every
   *  call another computer's session makes here (lane INT passes the daemon's). */
  peers?: BrowserPeers;
  /** Lane H's device registry: a revoked device's streams end at once, whether or not its link has gone down yet. */
  devices?: Pick<DeviceRegistry, "watch">;
  grants?: PersonsBrowserGrants;
  emit?: (event: BrowserEvent) => void;
  /** The newest frame this environment has of a tab anyway (`tab-pictures.ts`). */
  latestFrame?: (tab: string) => SeenFrame | undefined;
  /** The headless shell's stream chunks (by default the service's own stream sender takes them). */
  streamData?: (stream: string, chunk: StreamChunk) => void;
  log?: (line: string) => void;
  /** For tests: the headless browser's own options on top. */
  headlessOptions?: Partial<HeadlessBrowserOptions>;
}

export interface DaemonBrowser {
  service: BrowserService;
  headless: HeadlessBrowser | undefined;
  /** The headless shell's network filter's ports (none on a desktop: the app has its own), for lane C's fence. */
  filterPorts(): number[];
  configure(config: BrowserNetworkConfig): Promise<void>;
  shutdown(): Promise<void>;
}

/** The socket-table and process-table lookups behind the filter's check of who connects. Windows reads the process table
 *  through PowerShell, which takes seconds on a loaded machine; the default 5 s limit killed it (exit 143), the table
 *  "couldn't be read" and the shell's own connection was refused, so a page never loaded. A real hang still ends. */
const slowRun = (log?: (line: string) => void): RunCommand => retryOnceIfKilled((cmd, args) => bunRun(cmd, args, 30_000), log);

/** A read that its time limit killed (exit 143, or 137) is asked once more, and each read's time is said when it fails: a runner that is only slow
 *  then answers the second time, and a log shows how long the first took. Any other answer, and a second failure, are passed on unchanged (the filter still refuses what it cannot read). */
export function retryOnceIfKilled(run: RunCommand, log?: (line: string) => void, now: () => number = Date.now): RunCommand {
  return async (cmd, args) => {
    const t0 = now();
    try { return await run(cmd, args); } catch (err) {
      const killed = err instanceof Error && /\bexited (143|137)\b/.test(err.message);
      log?.(`browser network filter: ${cmd} failed after ${now() - t0} ms (${err instanceof Error ? err.message : String(err)})${killed ? "; asking once more" : ""}`);
      if (!killed) throw err;
    }
    const t1 = now();
    try { return await run(cmd, args); } catch (err) {
      log?.(`browser network filter: ${cmd} failed again after ${now() - t1} ms (${err instanceof Error ? err.message : String(err)})`);
      throw err;
    }
  };
}

export function startBrowser(o: StartBrowserOptions): DaemonBrowser {
  let headless: HeadlessBrowser | undefined;
  let filter: NetworkFilter | undefined;
  if (o.headless) {
    // Only the headless shells' own processes (and their children, where their network runs) may use the filter.
    const owner = new PeerOwner({
      platform: process.platform,
      run: slowRun(o.log),
      allowedPids: async () => (headless === undefined ? [] : processTree(headless.browserPids(), { platform: process.platform, run: slowRun(o.log), exclude: [process.pid] })),
      ...(o.log !== undefined ? { log: o.log } : {}),
    });
    filter = new NetworkFilter({ acceptPeer: (peer, port) => owner.accepts(peer, port), ...(o.log !== undefined ? { log: o.log } : {}) });
  }
  let service: BrowserService;
  if (filter !== undefined) {
    headless = new HeadlessBrowser({
      dir: join(o.home, "browser"),
      computer: o.computer,
      network: filter,
      report: (events) => service.report(events),
      // The shell's JPEG frames go to the service's stream sender, as the app's chunks do.
      streamData: o.streamData ?? ((stream, chunk) => service.streamData(stream, chunk)),
      ...(o.log !== undefined ? { log: o.log } : {}),
      ...o.headlessOptions,
    });
  }
  const port = (): AppTabPort | undefined => (headless !== undefined ? headless : o.app?.());
  service = new BrowserService({
    computer: o.computer,
    app: port,
    ...(o.network !== undefined ? { network: o.network } : {}),
    ...(o.peers !== undefined ? { peers: o.peers } : {}),
    ...(o.grants !== undefined ? { grants: o.grants } : {}),
    ...(o.devices !== undefined ? { devices: o.devices } : {}),
    ...(o.emit !== undefined ? { emit: o.emit } : {}),
    ...(o.latestFrame !== undefined ? { latestFrame: o.latestFrame } : {}),
    ...(o.log !== undefined ? { log: o.log } : {}),
  });
  const unserve = o.peers !== undefined ? serveBrowserPeers({ service, peers: o.peers }) : () => undefined;
  if (headless !== undefined) void service.configure(service.networkConfig).catch((e) => o.log?.(`browser: the network settings didn't apply: ${String(e)}`));
  return {
    service,
    headless,
    filterPorts: () => filter?.listenerPorts() ?? [],
    configure: (config) => service.configure(config),
    shutdown: async () => {
      unserve();
      service.dispose();
      await headless?.shutdown();
      await filter?.close();
    },
  };
}
