// The picture of one of the person's own apps on a Mac: the app's own icon, as this Mac has it, made small once and kept beside the other apps'
// (`approvals/app-access.ts`' icon store). Only its icon file is read; the app isn't started.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IconStore } from "../approvals/app-access";
import { macPart } from "../registry/connector-list";
import { CONNECTOR_ROW } from "../registry/ok-words";

const FILES: Readonly<Record<string, string>> = {
  "apple-calendar": "Calendar.app/Contents/Resources/AppIcon.icns", "apple-mail": "Mail.app/Contents/Resources/ApplicationIcon.icns", "apple-reminders": "Reminders.app/Contents/Resources/AppIcon.icns",
  "apple-contacts": "Contacts.app/Contents/Resources/Contacts.icns", "apple-notes": "Notes.app/Contents/Resources/AppIcon.icns", "apple-music": "Music.app/Contents/Resources/AppIcon.icns",
  imessage: "Messages.app/Contents/Resources/AppIcon.icns", "imessage-history": "Messages.app/Contents/Resources/AppIcon.icns",
};
const SIDE = 96, WAIT_MS = 3_000;

export async function partPicture(plugin: string, icons: IconStore, apps = "/System/Applications"): Promise<void> {
  const id = macPart(plugin)?.id, file = id === undefined ? undefined : FILES[id];
  if (id === undefined || file === undefined || process.platform !== "darwin" || icons.read(`${CONNECTOR_ROW}${id}`) !== null || !existsSync(join(apps, file))) return;
  const dir = mkdtempSync(join(tmpdir(), "moss-icon-")), out = join(dir, "icon.png");
  try {
    await new Promise<void>((done) => {
      const p = spawn("/usr/bin/sips", ["-s", "format", "png", "-z", String(SIDE), String(SIDE), join(apps, file), "--out", out], { stdio: "ignore", timeout: WAIT_MS });
      p.on("error", () => done());
      p.on("exit", () => done());
    });
    icons.write(`${CONNECTOR_ROW}${id}`, readFileSync(out).toString("base64"));
  } catch { /* a card without a picture is still a card */ } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The picture it has now; one that isn't made yet is made for the next time it is asked. */
export function pictureNow(plugin: string, icons: IconStore): string | undefined {
  const id = macPart(plugin)?.id, png = id === undefined ? null : icons.read(`${CONNECTOR_ROW}${id}`);
  if (png === null) void partPicture(plugin, icons);
  return png ?? undefined;
}
