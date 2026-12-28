// A share belongs to the interactive Windows account. No MOSS grant can connect it or
// supply a sign-in. Keep Windows' own error, and never echo a command or credentials here.
export const WINDOWS_DRIVE_HELP = "Open the network folder in File Explorer on this environment, reconnect the drive if needed and sign in there if asked. Then try again.";

/** An actual network error, or a file access failure on a share. A read-rule refusal
 *  is a different decision and must never suggest that signing in will change it. */
export function windowsDriveHint(target: string, error: string): string | undefined {
  if (!error || /read rule|permission rule|denied by|network and device paths can't be judged/i.test(error)) return undefined;
  if (/network (?:path|name|connection|folder).{0,35}(?:not found|unavailable|no longer|could not)|couldn't reach the network folder|cannot find drive\. a drive with the name/i.test(error)) return WINDOWS_DRIVE_HELP;
  const share = /(?:^|[\s"'=])(?:\\\\|\/\/)[^\\/\s]+[\\/][^\\/\s]+/.test(target);
  const drive = /(?:^|[\s"'=])[a-z]:[\\/]/i.test(target);
  if (!(share || drive)) return undefined;
  if (/logon failure|user ?name or password is incorrect|network password is not correct/i.test(error)) return WINDOWS_DRIVE_HELP;
  if (!/\b(?:EACCES|EPERM|ENETUNREACH|EHOSTUNREACH|ENETDOWN|ENOTCONN)\b|access (?:is |to .{0,200}is )?denied|permission denied|unauthorizedaccessexception/i.test(error)) return undefined;
  return share ? WINDOWS_DRIVE_HELP : "If this is a mapped drive, open it in File Explorer on this environment and sign in there if asked.";
}
