// Where a synced key's current value came from, and which computer renews a sign-in (lead L12's key sync). Read by
// the credential rows and the plugin sign-in rows; filled by the keys stream (sync/keys.ts). Never a value.
import type { Unsubscribe } from "../contracts/common";

/** A synced item: a provider slot, tool key or MCP sign-in in the named store, or a plugin's own secret. */
export type KeyItemId =
  | { store: "named"; name: string }
  | { store: "plugin"; pluginId: string; name: string };

export interface KeyFrom {
  /** The tree name of the computer that wrote the current value. */
  computer: string;
  /** When it was written there (shared clock, ms). */
  at: number;
}

export interface KeyRenewsOn {
  /** The tree name of the computer that renews this sign-in. */
  computer: string;
  /** Whether that is this computer. */
  self: boolean;
  /** `off`: the renewing computer can't be reached and no main lease lets this one take over. */
  waiting?: "off";
  /** With `off`: the sign-in's record id, which `signins.renewHere` takes (the row's "Renew here instead"). */
  id?: string;
}

export interface KeyOrigins {
  /** Undefined when the current value was written on this computer, or the item doesn't sync. */
  fromOf(item: KeyItemId): KeyFrom | undefined;
  /** Undefined for anything but a synced sign-in. */
  renewsOn(item: KeyItemId): KeyRenewsOn | undefined;
  /** Which version of the item this is, wherever it was written, a removal included: another text once it changed. Undefined with no
   *  record of it. From memory: never the item itself, never a read of the store. */
  versionOf(item: KeyItemId): string | undefined;
  /** Called whenever an answer above may have changed. */
  watch(fn: () => void): Unsubscribe;
}

/** What answers before the keys stream is up: nothing came from elsewhere. */
export const NO_KEY_ORIGINS: KeyOrigins = { fromOf: () => undefined, renewsOn: () => undefined, versionOf: () => undefined, watch: () => () => {} };
