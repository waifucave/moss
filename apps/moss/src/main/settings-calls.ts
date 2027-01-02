// The engine's calls Settings makes for what it draws from the settings list and its neighbours (plugins/moss/plugins/settings/client/
// door.ts), and the Library's (plugins/moss/plugins/panel/client/library), and which of them are a change: a change goes only right after the person's own press (main asks `personPressed`), a
// read any time. A method that isn't here is never sent, whatever the page asks. The engine holds each to its own rule and cards.
export const SETTINGS_CALLS: Readonly<Record<string, "read" | "press">> = {
  "settings.list": "read",
  "settings.choices": "read",
  "settings.icon": "read",
  "settings.set": "press",
  "plugin.list": "read",
  "plugin.get": "read",
  "plugin.connector.list": "read",
  "plugin.auth.list": "read",
  "plugin.settings.set": "press",
  "plugin.setEnabled": "press",
  "plugin.remove": "press",
  "plugin.update": "press",
  "plugin.pin": "press",
  "plugin.setPlace": "press",
  "notify.mutes": "read",
  "notify.setMuted": "press",
  "point.active.list": "read",
  "point.active.set": "press",
  "tool.permissions": "read",
  "tool.setPermission": "press",
  "tool.setAvailability": "press",
  "tool.takeBackRule": "press",
  "device.rename": "press",
  "main.set": "press",
  "library.list": "read",
  "library.preview": "read",
  "library.read": "read",
  "library.open": "press",
  "library.space": "read",
  "library.remove": "press",
  "usage.plans": "read",
  "device.leave": "press",
  "device.addBack": "press",
  "reads.list": "read",
  "reads.deny": "press",
  "reads.remove": "press",
  "secret.saved": "read",
  "secret.save": "press",
  "secret.remove": "press",
};

const LOCAL_FILES = "model.localFiles";

/** The params as they go to the engine: what a page may not say for the person is dropped or set here. */
export function settingsParams(method: string, raw: unknown): Record<string, unknown> {
  const p = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
  // A choice that needs the person's confirmation (Fully automatic) has its own way, the level's card: never a page's word. Only whether the local model that
  // is here may go before the new one comes is asked in its row, and the press on that answer makes this call.
  if (method !== "settings.set" || p.id !== LOCAL_FILES) delete p.confirmed;
  // A key goes through the settings list's own entry, never as a plain field; a removal always asks on its card.
  if (method === "plugin.settings.set") p.noSecret = true;
  if (method === "plugin.remove") p.card = true;
  if (method === "plugin.update") return p.list === true || typeof p.id !== "string" ? { list: true } : { id: p.id, card: true };
  return p;
}
