// Windows: the account half of a mount lease (`<account SID>/<logon part>`, the helper's `mount.callers`). The account
// SID is the install marker's own record for the pool principal the fence leased for the command: never a SID read
// from anything else (a launcher's report, a token, a name lookup). The helper accepts only an account's own SID
// (native/mount/src/windows/fs.rs, `is_account_sid`): the same rule here, so a lease the helper would refuse is never
// sent. Not wired yet (docs/design/windows-mount.md, "Before the Windows mount is wired").

import type { InstallMarker } from "../fence/win-sandbox";

/** An account's own SID, as the helper takes it: `S-1-5-21-<a>-<b>-<c>-<rid>`, never a well-known or built-in one. */
export const ACCOUNT_SID_RE = /^S-1-5-21-\d{1,10}-\d{1,10}-\d{1,10}-\d{1,10}$/;

/** The leased principal's SID from the install marker, or why there is none (the command is then refused). */
export function leaseAccountSid(marker: InstallMarker | null, principal: string): { sid: string } | { why: string } {
  if (marker === null) return { why: "the sandbox's install record can't be read" };
  const found = marker.members.filter((m) => m.principal === principal);
  if (found.length !== 1) return { why: `the sandbox's install record names ${found.length === 0 ? "no" : "more than one"} account ${principal}` };
  const sid = found[0]!.principalSid;
  if (sid === null || !ACCOUNT_SID_RE.test(sid)) return { why: `the sandbox's install record has no account SID for ${principal}` };
  return { sid };
}
