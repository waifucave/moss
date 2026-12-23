// The places on THIS computer that MOSS itself named to a session, which an attached session opens here whichever computer
// it is attached to (`TreeRouter`: "a path means the attached computer's", except these). One list, built from where each
// is defined, never from a guess at a path's look:
//
// | Place                         | Defined by                                                                         |
// | :---------------------------- | :--------------------------------------------------------------------------------- |
// | the session's scratch folder  | `bots/paths.ts` `botPaths(...).scratch` / `sessionScratchDir`                      |
// | the bot's memory, agent logs  | `bots/paths.ts` `botPaths(...).memory` and `.agents`                                |
// | the session's folder of copies| `fence/sandbox-settings.ts` `remoteReadsFolder`                                     |
// | saved long tool output        | `agent/paths.ts` `storeProjectsDir` (`<store home>/projects/<key>/<sid>/tool-results/`) |
// | what the person sent          | `bots/staged-files.ts` `receivedRootOf`                                             |
// | skills (a plugin's folder)    | the plugin registry's records' `folder`                                             |
//
// Pictures the person attached are kept with what they sent (`receivedRootOf`); one staged before that is in the session's temp
// folder, named to it as a single file: `extra` is where a caller adds paths it knows by name.
import type { Os } from "@waifucave/moss-protocol";
import { storeProjectsDir } from "../agent/paths";
import { receivedRootOf } from "../bots/staged-files";
import { remoteReadsFolder } from "../fence/sandbox-settings";
import { pathWithin } from "../fence/fold";

export interface EnginePlacesInput {
  /** The MOSS home. */
  home: string;
  os: Os;
  sessionId: string;
  scratch: string;
  memory?: string;
  agents?: string;
  /** The plugins' folders on this computer (skills live inside them), read each time: plugins change. */
  pluginFolders?(): readonly string[];
  /** Other places the caller names itself (a picture's staged file). */
  extra?(): readonly string[];
}

/** The folders and files MOSS named to this session, as real paths on this computer. */
export function enginePlaces(i: EnginePlacesInput): string[] {
  return [
    i.scratch, ...(i.memory === undefined ? [] : [i.memory]), ...(i.agents === undefined ? [] : [i.agents]),
    remoteReadsFolder(i.home, i.sessionId, i.os), storeProjectsDir(i.home), receivedRootOf(i.home),
    ...(i.pluginFolders?.() ?? []), ...(i.extra?.() ?? []),
  ];
}

/** Whether `path` is one of those places or inside one: a plain comparison, no disk. */
export function insideEnginePlace(path: string, i: EnginePlacesInput): boolean {
  return enginePlaces(i).some((root) => pathWithin(path, root, i.os));
}
