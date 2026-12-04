// The engine notice for a credential file MOSS can't hold back from commands (win-tool-env.ts `stampableStoreSecrets`): a moved store's file the person
// can't change the permissions of (an administrator's npm prefix). The notice's contract (protocol `EngineNotice`): the sentence is MOSS's own fixed words,
// never a name a command or another computer chose; the file goes in `where.file`, shown beside the sentence as a name. Both apps draw `text` and `where`
// and never the kind (apps/moss/src/window/list/Notices.tsx, apps/desktop/src/core/notices.ts), so a new kind needs no registering there; the island
// has a line per kind with a general one for the rest (engine-notices/island.ts).
import type { NoticeInput } from "../engine-notices/store";

export const CREDENTIAL_NOTICE_KIND = "windows-credential-undenied";

export const CREDENTIAL_NOTICE_TEXT =
  "MOSS can't hold a credential file back from commands: you can't change its permissions (an administrator's), so commands can read it wherever Windows' own permissions let them. Give yourself control of the file, or move it into your home, and MOSS holds it back.";

export function undeniedCredentialNotice(path: string): NoticeInput {
  return { kind: CREDENTIAL_NOTICE_KIND, text: CREDENTIAL_NOTICE_TEXT, where: { file: path } };
}
