// What kind of environment this computer is for agents (`list_environments`, `tree/computer-tools.ts`): `desktop` when a MOSS or MOSS
// Code app is installed here, `headless` when the engine runs alone (a server, a VM). The source is the engine's own record of the
// installed apps under its home (`<home>/apps/*.json`, the records it reads to find its background host: `appRecordsSource`), whose
// bundle is on disk. An app that connects during the run makes it `desktop` too (`ComputerNode.appConnected`), which covers a desktop
// whose record is missing. Never the display: `hasDisplay` says nothing about it.
//
// Read at the node's start and when an app connects: a local file of the engine's own home, never a live folder, the network or
// another process.
import { existsSync } from "node:fs";
import { appRecordsSource } from "../host/world";

/** A computer's kind, as it says it in its hello. */
export type ComputerKind = "desktop" | "headless";

/** What another computer said, as a kind this engine knows; a value it doesn't know (a later release's) is none. */
export function computerKindOf(value: unknown): ComputerKind | undefined {
  return value === "desktop" || value === "headless" ? value : undefined;
}

/** This computer's kind from its home's app records: an installed MOSS or MOSS Code is a desktop. */
export function installedAppsKind(mossHome: string, exists: (p: string) => boolean = existsSync): ComputerKind {
  return appRecordsSource(mossHome, exists, "code") !== undefined || appRecordsSource(mossHome, exists, "moss") !== undefined ? "desktop" : "headless";
}
