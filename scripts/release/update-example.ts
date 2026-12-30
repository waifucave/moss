// The same stores the engine opens. No network sign-in: the stub account has a
// separate device item in the real vault, so no fake credentials reach a service.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { SystemClock } from "../../packages/core/src/clock/system-clock";
import { BotRecordStore } from "../../packages/core/src/bots/records";
import { SessionStore } from "../../packages/core/src/sessions/store";
import { mintRoutineId, parseRoutine, serializeRoutine } from "../../packages/core/src/routines/file";
import { loadSettings, saveSettings, Settings } from "../../packages/core/src/settings";
import { AccountClient } from "../../packages/core/src/identity/account";
import { DeviceKey } from "../../packages/core/src/identity/device-key";
import { Secret, type SecretRef } from "../../packages/core/src/contracts/secret-store";
import { openMossSecretStore } from "../../packages/core/src/secrets/moss-secret-store";
import { keychainService } from "../../packages/core/src/profile";

export interface Kept { bot: string; session: string; routine: string; note: string; account: string }

async function account(home: string, create: boolean): Promise<string> {
  const store = await openMossSecretStore({ home, service: keychainService("dist", home), interactive: false });
  const ref = (r: SecretRef): SecretRef => ({ owner: { kind: "device" }, name: "update-check:" + r.name });
  const device = await DeviceKey.loadOrCreate(store, ref({ owner: { kind: "device" }, name: "fixture" }));
  const client = new AccountClient({
    clock: new SystemClock(), device,
    config: { authUrl: "http://127.0.0.1", serviceUrl: "http://127.0.0.1", anonKey: randomUUID() },
    store: {
      get: r => store.get(ref(r)), set: (r, value, options) => store.set(ref(r), value, options),
      delete: r => store.delete(ref(r)),
    },
    fetch: async () => {
      if (!create) throw new Error("account attempted a second login");
      return Response.json({ user: { id: randomUUID() }, access_token: randomUUID(), refresh_token: randomUUID(), expires_in: 86400 });
    },
  });
  try {
    if (create) await client.signInWithPassword("fixture@example.invalid", new Secret(randomUUID()));
    const view = await client.status();
    if (!view.signedIn || !view.user?.id) throw new Error("the sign-in was lost");
    return view.user.id;
  } finally { client.close(); }
}

export async function example(home: string, kept?: Kept): Promise<Kept> {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_ENVIRONMENT !== "github-hosted") throw new Error("hosted runners only");
  mkdirSync(home, { recursive: true });
  const bots = new BotRecordStore({ home, clock: new SystemClock() });
  const sessions = new SessionStore(home);
  const settings = join(home, "settings.json");
  try {
    if (!kept) {
      const note = "Garden " + randomUUID();
      const bot = (await bots.create({ name: "Fern", instructions: note }, { kind: "user" })).id;
      const session = sessions.createSession("global");
      sessions.append(session, { type: "user_message", threadId: "main", sessionId: session, text: note, clientName: "update-check" });
      const routine = mintRoutineId();
      const folder = join(home, "routines", bot);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "Garden.md"), serializeRoutine({
        id: routine, name: "Garden", body: note, paused: true, missed: "skip",
        triggers: [{ type: "schedule", spec: "0 9 * * 1" }],
      }));
      // A's unsigned Mac app records its version but cannot install a home engine.
      const current = process.platform === "darwin" && !existsSync(settings) ? Settings.parse({ schemaVersion: 3 }) : loadSettings(settings);
      saveSettings(settings, { ...current, updates: { channel: "stable" } });
      kept = { bot, session, routine, note, account: await account(home, true) };
    }
    const routine = parseRoutine(readFileSync(join(home, "routines", kept.bot, "Garden.md"), "utf8"), "Garden", true);
    if (!routine.ok || routine.routine.id !== kept.routine || routine.routine.body.trim() !== kept.note || !routine.routine.paused) throw new Error("the routine changed");
    if (bots.get(kept.bot)?.name !== "Fern" || bots.instructions(kept.bot).trim() !== kept.note) throw new Error("the bot changed");
    const messages = sessions.read(kept.session).filter(e => e.type === "user_message");
    if (messages.length !== 1 || messages[0]?.text !== kept.note) throw new Error("the session changed");
    if (loadSettings(settings).updates?.channel !== "stable") throw new Error("the setting changed");
    if (await account(home, false) !== kept.account) throw new Error("the fixture account changed");
    console.log("Kept the bot, session and message, paused routine, update setting and isolated account");
    return kept;
  } finally { sessions.close(); }
}
