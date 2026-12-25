# `vendor/srt-win`: MOSS's Windows launcher (lane C, C-M2 part 2)

The Bash fence on Windows runs bots' commands as a dedicated per-user sandbox principal
(`moss-sb-` + 8 hex chars of the owner's SID) through the `srt-win` launcher, vendored from
`anthropics/sandbox-runtime` (Apache-2.0) at the pinned tag/commit in
`packages/core/src/fence/win-sandbox.ts` (`SRT_WIN_TAG`, `SRT_WIN_COMMIT`).

- `vendor/srt-win-src/` is the pinned source tree. It is a **build input, never
  committed**: `scripts/build-srt-win.ps1` clones it at the pinned commit,
  applies `vendor/srt-win/patches/*.patch`, and verifies `HEAD` before building.
  (Same pattern as `.clover-sdk/`.)
- `vendor/srt-win/patches/` is MOSS's patch set on the vendored launcher.
  `0001-per-principal-setup-records.patch` keys the install record and credential
  per principal (`HKLM\SOFTWARE\sandbox-runtime\Users\<name>`, `Cred\<name>`)
  and adds a `--user` selector to `exec`, `user status` and `uninstall`, so one
  install no longer orphans another's launch path. The global record keeps its
  exact semantics (last install wins); everything new is opt-in behind `--user`.
  `0002-session-0-named-objects.patch` lets a broker in session 0 (a password
  scheduled task) launch: there the named-object grant isn't made (no
  `\Sessions\0\...` directory exists, and the global one must not be changed).
  `0003-network-open-principal.patch` adds `install --network-open`: the account's
  user-keyed filter blocks only the cloud metadata addresses (169.254.0.0/16,
  168.63.129.16, 100.100.100.200, 192.0.0.192, fd00:ec2::254, and the IPv4 ones
  IPv4-mapped), for the account that runs a command the person approved to leave
  the sandbox.
  `0004-delete-child-deny-on-the-parent-alone.patch` writes the FILE_DELETE_CHILD deny
  srt-win puts on a denied target's parent without inheritance, so stamping it no longer
  walks the whole tree below the parent (a target at a profile's top cost ~25 s a command);
  a write-denied target carries its own inheritable FILE_DELETE_CHILD deny instead, which
  the parent's inherited one gave it before (the write mask lacks that right).
  `0006-no-placeholder-folders-in-the-profile.patch` stops `profile grant` from creating each
  missing protected folder of its built-in list (`.aws`, `.ssh`, `.docker`, `.config\gh`…) empty in the
  person's home: MOSS makes nothing in a person's home to protect a name. A protected path made later
  is still unreadable (every folder on its way is a non-inheriting container) and no grant may sit
  above it; placeholders an older launcher made stay recorded, so `profile forget` removes them.
  `0007-one-holder-several-accounts.patch` records the sandbox account each hold stands for (a new table
  `ace_hold_sids`, added beside the old ones: nothing renamed away, no old row touched). One long-lived holder stamps
  one path for several accounts; `acl restore` for one account now lifts only that account's ACE and keeps the hold
  for the others, and crash recovery converges each row with its OWN SID (taken only if the machine store names it
  an installed account). An old row with no account is released for every installed account, each converged on its
  own recorded holds. Before it, a release deleted every row of the holder and lifted one account's ACE, and recovery
  used the setup record's one SID: another account's inheritable deny stayed on disk with no row to lift it.
  `0009-unrecorded-holds-count-for-every-account.patch`: the DENY of a hold with no recorded account (an older launcher's) counts for every account while its holder lives, so an
  old engine's deny survives another account's converge during an upgrade; an unrecorded GRANT stays the setup-record account's alone (0008 is lane PW's).
  `0009-unrecorded-holds-count-for-every-account.patch`: a hold with no recorded account (an older launcher's) counts for every account while its holder lives, so an
  old engine's deny survives another account's converge during an upgrade (0008 is lane PW's).
  `0008-profile-grant-refresh-children.patch` adds `profile grant --refresh-children`: the grant in
  force brought up to date with what is new in its containers (a folder made at the top of the home, a
  tool's first store in `.cargo` or `AppData\Roaming`), one level each, without making it again and
  while sessions run. Each new object gets the entry a full run would give it; only allows are written,
  no exclusion or recorded path is touched, and an object owned by anyone but the user, Administrators
  or SYSTEM is skipped. Recorded like a full run's entries, so `profile forget` removes them.
  `0011-launch-checks-its-own-sublayers-loopback-mode.patch`: `exec --user <name> --allow-loopback` checks the loopback mode recorded for THAT account's
  sublayer (`Users\<name>\SublayerGuid`), not the machine-wide reading, which is open only when every recorded sublayer is: one account installed without loopback
  (the escape account's network-open filters) made every launch as a pool account exit 19. Without `--user` the machine-wide reading is used as before.
  `0010-stamp-deny-delete-on-the-folders-above-a-target.patch`: `acl stamp` also reads `denyDelete: [...]` from its stdin: each existing folder named there carries the sandbox
  account's DELETE deny on the object alone (no inheritance), so a folder above a denied target can't be renamed away with it (the person's Read rules in a coding session's shell).
  `0012-stamp-delete-child-deny-with-the-delete-deny.patch`: each folder `acl stamp`'s `denyDelete` names carries the account's delete-child deny too (object only), so a parent whose own
  list gives the account FILE_DELETE_CHILD (an inherited `Users:(F)`) can't be the route of a rename past the folder's DELETE deny.
  `0013-a-replaced-file-takes-the-deny-of-its-path.patch`: a held file replaced at its path (a write-then-rename save, such as MOSS's secrets file at a sign-in,
  a token refresh or a pairing) no longer makes every later `acl stamp` naming it refuse with "file_id changed since prior deny" while another account's hold on it
  stands: for the deny kinds the record takes the new object's id, and the new object gets the deny of every installed account that holds the path, the denies
  the old one had. A grant, or a path that also carries one, is refused as before; the hardlink refusal still runs first.
  `0014-a-kept-open-stdin-reaches-the-command.patch`: `exec --forward-stdin` passes the launcher's own stdin on to the command as it comes, and its end with it (an agent's terminal,
  `write_stdin`, another environment's input). MOSS gives it only for a run whose input is kept open; without it a command finds its stdin at its end, as before. No right, token, deny
  or filter is touched.
- `vendor/srt-win/srt-win.exe` is the static-CRT build lane M's CI makes and
  signs (with the patches applied); the Authenticode digest check in
  `packages/core/src/fence/windows-launcher.ts` (`SRT_WIN_PINS`) fails closed
  on a mismatch, exit 3 on every launch.

Upstream-ready description (for the owner to send upstream; no upstream post
is made from here): keep one machine-global setup record working exactly as
today, and add opt-in per-principal records plus a `--user` selector on
`exec`, `user status` and `uninstall`, so hosts that run one sandbox
principal per session can install several principals side by side and address
each launch explicitly, without changing the default `srt-sandbox` flow.

License: the launcher's own `LICENSE` (Apache-2.0) applies to everything under
`vendor/srt-win-src/` and to `srt-win.exe`; see the upstream repo.
