import type { DeviceConn } from "../device-cli";
import { ARRIVAL_WAIT_MS, type TaskDeps } from "./core";

/** Subscribe before the first snapshot. A change during a read must wake the following sleep too. */
export async function watchTask(session: string, open: (closed: () => void) => Promise<DeviceConn>): Promise<TaskDeps & { close(): void }> {
  let changed = false;
  let wake: (() => void) | undefined;
  const signal = () => {
    changed = true;
    wake?.();
  };
  const conn = await open(signal);
  conn.onEvent(event => {
    const row = event.session as { id?: string } | undefined;
    if ((event.type === "session_changed" && row?.id === session) ||
        (event.sessionId === session && ["turn_completed", "turn_started", "user_message", "agent_finished", "error"].includes(String(event.type)))) signal();
  });
  try {
    await conn.request("events.subscribe", { areas: ["sessions"] });
    await conn.request("session.attach", { id: session });
  } catch (e) { conn.close(); throw e; }
  return {
    call: (method, params) => conn.request(method, params),
    close: () => conn.close(),
    // A missing remote conversation has its own arrival deadline. Also recover from a missed notification.
    pollMs: ARRIVAL_WAIT_MS,
    sleep: ms => new Promise<void>(resolve => {
      const timer = setTimeout(() => wake?.(), ms);
      wake = () => {
        clearTimeout(timer);
        wake = undefined;
        changed = false;
        resolve();
      };
      if (changed) wake();
    }),
  };
}
