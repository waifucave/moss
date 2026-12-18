// Whether MOSS shows its "<Bot> needs you" notification: the notifier's own needsYou switch (the `moss/notifications`
// plugin's field, which Settings in MOSS and MOSS Code edits). Off means no notification. With no answer from the engine the
// notification shows, so a card is never left unseen because a read failed.
import type { NotificationSwitches } from "../shared/view";

export async function needsYouShown(read: () => Promise<NotificationSwitches | { waiting: true }>): Promise<boolean> {
  try {
    const r = await read();
    return "waiting" in r ? true : r.needsYou;
  } catch {
    return true;
  }
}
