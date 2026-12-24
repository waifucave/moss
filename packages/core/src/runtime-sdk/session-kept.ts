import { mossSessions } from "./sessions";

/**
 * Whether the runtime keeps a conversation under `id` in this home. Only "there is none" is a no: a store that can't be read just now throws,
 * and an id it holds twice is a yes. A runtime started new under an id that has a conversation would answer with nothing remembered.
 */
export async function sessionKept(home: string, id: string): Promise<boolean> {
  try {
    await mossSessions(home).getSessionInfo(id);
    return true;
  } catch (err) {
    const e = err as { name?: unknown; reason?: unknown } | null;
    if (e?.name === "SessionNotFoundError") return e.reason !== "not_found";
    throw err;
  }
}
