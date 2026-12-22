// Linux: whether the user's Secret Service (gnome-keyring, KWallet's, KeePassXC's) is there and open, learned WITHOUT asking it for anything that
// could raise a prompt. `Bun.secrets` has no lock-state call, and a read or write on a locked (or not yet made) login keyring starts the unlock
// prompt: on a login with nobody to answer it (a server, an auto-login desktop) the call then never returns. The Secret Service's own
// answer to "which collection is the default, and is it locked" is a plain property read on the session bus, which prompts nothing:
//
//   Service.ReadAlias("default") -> the default collection's path, or "/" when there is none (a keyring never made: making it asks for a password)
//   Properties.Get(path, Collection, "Locked") -> true or false
//
// The bus is spoken to by the engine's own small D-Bus client (`fence/linux-secret-broker.ts`'s `BusClient`), outside any sandbox, with a time limit
// on every step. A bus or service that is not there is `absent`; one that is there and does not answer in time is `locked` (its keys are not
// reachable now); one that answers in a way this does not understand is `unknown`, and the caller falls back to its own bounded probe.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BusClient, unixBusPath } from "../fence/linux-secret-broker";
import { Variant, type DValue } from "../fence/dbus-wire";

export type SecretServiceState = "unlocked" | "locked" | "absent" | "unknown";

const DBUS = "org.freedesktop.DBus";
const SECRETS = "org.freedesktop.secrets";
const SERVICE_PATH = "/org/freedesktop/secrets";
const I_SERVICE = "org.freedesktop.Secret.Service";
const I_COLLECTION = "org.freedesktop.Secret.Collection";
const I_PROPS = "org.freedesktop.DBus.Properties";

/** How long each step may take: the service may have to start (a login's first call activates it). */
const STEP_MS = 5_000;

/** The session bus's socket: the address the environment names, else the login's own `$XDG_RUNTIME_DIR/bus` (what a session bus is where the
 *  address is not exported), else none. */
export function sessionBusSocket(env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const named = unixBusPath(env.DBUS_SESSION_BUS_ADDRESS);
  if (named !== null) return named;
  if (env.DBUS_SESSION_BUS_ADDRESS) return null; // an address of a kind this does not speak: not a bus it can ask
  const runtime = env.XDG_RUNTIME_DIR;
  const guess = runtime ? join(runtime, "bus") : null;
  return guess !== null && existsSync(guess) ? guess : null;
}

const ABSENT = /ServiceUnknown|NameHasNoOwner|Spawn\.|ServiceNotFound|ECONNREFUSED|ENOENT|EACCES|EPERM|session bus (didn't answer|refused)/i;

/** Whether the default collection of the user's Secret Service is open, shut, made at all or not there, with nothing asked that prompts. */
export async function secretServiceState(env: Readonly<Record<string, string | undefined>> = process.env, stepMs = STEP_MS): Promise<SecretServiceState> {
  const path = sessionBusSocket(env);
  if (path === null) return "absent";
  const bus = new BusClient(path, stepMs);
  try {
    await bus.call(DBUS, "/org/freedesktop/DBus", DBUS, "Hello");
    const alias = await bus.call(SECRETS, SERVICE_PATH, I_SERVICE, "ReadAlias", "s", ["default"]);
    const collection = alias.body[0];
    if (typeof collection !== "string") return "unknown";
    // No default collection: the keyring was never made on this login, and making it asks for a password. Nothing here can answer that.
    if (collection === "/") return "locked";
    const locked = await bus.call(SECRETS, collection, I_PROPS, "Get", "ss", [I_COLLECTION, "Locked"]);
    const v: DValue | undefined = locked.body[0];
    const value = v instanceof Variant ? v.value : v;
    return typeof value === "boolean" ? (value ? "locked" : "unlocked") : "unknown";
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/timed out/i.test(m)) return "locked"; // there, and not answering: its keys are not reachable now
    return ABSENT.test(m) ? "absent" : "unknown";
  } finally {
    bus.close();
  }
}
