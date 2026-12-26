# A peer's command writing its folder on a Windows holder: design

Written 28 November 2026, and built. This is the design for owed item "a peer's command writing its folder on Windows"
(`docs/across-computers-owed.md`, step 3b). Windows follows Linux's rule: hold what exists,
sweep afterwards, and check identity. Reviewer a8f9eaf75511cf722 read the first version and asked for four changes,
which are folded in below (§2.2, §2.3, §3, §4). The second reading added the known-folder table (§2.2), the renamed
known folder (§3) and failing closed on a failed move (§3b). With those written in, the design is approved.

§7 says where the code follows this design and where it differs.

## 1. What holds today, and why macOS's rule can't be followed

A peer call that is given its folder runs under the fence a local bot's commands get: `fencedSpawner` over
`peerFence` with the folder, so the same win-fenced plan. The folder is a persistent write root. Its denies are
`peerFolderDenies(folder, os: "windows")`: the run-later patterns `<folder>\**\.git`, `.envrc`, `.vscode` and the
rest, plus the user's secret places.

- **Rule 4.** Every match that exists at the start is stamped with a deny-write. The `**` walk has no depth cap, only a
  budget of 200,000 entries per root. Past the budget, the folders it didn't read are denied whole (at most 256 after
  collapsing).
- **Rule 7.** After the run, the patterns are walked again, and a new match is moved into the MOSS home's quarantine.
- **Why not macOS's rule.** NTFS ACLs sit on objects, not on names, so nothing can refuse a `.git` that doesn't exist
  yet.
- **What the stamps refuse.** With srt-win patch 0004 a stamped entry can't be replaced in place: the write deny holds
  DELETE, and its parent carries a FILE_DELETE_CHILD deny. A command can still rename a folder ABOVE a held entry,
  because the root's MODIFY_NO_FDC grants DELETE on it. It can also make a junction there, which needs no privilege.

Today rule 7 compares by path (`quarantinePatternMatches`: a match is new only when its path wasn't in the start
walk). So `ren proj proj-old && mkdir proj\.git\hooks` keeps the planted `proj\.git` and moves the person's real repo,
now `proj-old\.git`, aside. The rest of this document replaces the path comparison with identities.

## 2. Identity records

### 2.1 The identity

An entry's identity is (volume serial, 64-bit file index, kind):

- It comes from `lstatSync(p, { bigint: true })`: `dev` and `ino`, as libuv reads them (`FileFsVolumeInformation`,
  `FileInternalInformation`). On NTFS this is the MFT reference, which is the low half of `FILE_ID_INFO`'s 128-bit
  id, the key srt-win itself uses (`path_id.rs`, `capture_file_id`).
- It must be read as a bigint: the sequence number puts it above 2^53.
- The kind is file, folder, or reparse point (junction or symbolic link), read with lstat, never following.
- **NTFS only.** On ReFS (a Dev Drive) the 64-bit index isn't guaranteed unique, so a folder on a volume that isn't
  NTFS gets no peer folder, and the bot is told why. The file system is learned once per volume per process from
  `fsutil fsinfo volumeinfo <drive>:` ("File System Name"), a plain exe with no PowerShell.
- **Fallback.** If the probe (§5, test 0) shows Bun's `ino` is 0 or rounded, the identity comes from an srt-win patch
  that adds `srt-win fs id --json <paths>` over `capture_file_id`. It is in `vendor/srt-win`.

### 2.2 What is recorded at the start (change 1: the chain)

Before the command runs, MOSS records:

- **Each held entry.** Every path rule 4 stamps under the folder: the held matches, and the folders denied whole past
  the budget. Each gets its identity.
- **Every folder on the way.** Every folder from the root down to each held entry, with its identity, so each folder
  is recorded once. A path that resolves through a link is never recorded: the start walk doesn't go through links,
  and the chain is lstat'ed component by component from the root.
- **Every reparse point the start walk saw** under the folder, by path and identity.

The cap is 10,000 records in all. Past the cap the call gets no folder: it runs temp-only, and the bot is told.

**The known-folder table** is kept separately, in memory, for the call only. It holds the identity of EVERY folder
the start walk lists, by path and identity, and §3 reads it. It isn't under the 10,000 cap: it is bounded by the walk's
own budget (200,000 entries per root), because it holds only the folders that walk already reads. Each entry costs one
bigint lstat at the start; the probe measures that cost on the runner (§5, test 0).

### 2.3 What is checked after the run

Every check goes from the root down, one lstat per component, and never through a link.

1. **The chain.** For each recorded path, the first folder on its way that is now a reparse point, or whose identity
   changed, or that is gone, is where the plant is. Take `ren proj proj-old && mklink /J proj C:\Users\x\other-repo`:
   the recorded `proj\.git` would resolve into other-repo, but the check stops at `proj`. That component itself (the
   junction, never what it points to) is moved aside. `winChainIsClean` already refuses moving a path that goes
   through a link. Moving the link itself is allowed, because the folders above it are checked clean by this same
   walk.
2. **The held entry.** A recorded path that still resolves through a clean chain but has a different identity is
   planted, and is moved aside with reason "replaced while held". Nothing is spared. On Linux, a start-time plain file
   replaced in the same parent is left alone, because that is how an editor saves. On Windows that can't happen: the
   stamps refuse it. So a replacement seen at the same path means a stamp failed, and it is moved aside and said as a
   fence fault.
3. **The same identity at another path (change 2).** When a match has a recorded identity at a path other than the
   recorded one:
   - **The moved original.** If the recorded path no longer has that identity (gone, or another object), this is the
     person's original, moved by the command. It is never moved aside; its deny ACE travels with it. It is said:
     "<original> was moved to <new path>".
   - **A hard link.** If the recorded path STILL has that identity, the new path is a hard link to a held file (for
     example `proj\sub\.envrc` linked to `proj\.envrc`). The new name is moved aside, which renames the name and leaves
     the file in place, and it is said. A held file whose `nlink` grew during the run is said too, even when the new
     name lies outside the walk.
   - **The probe** (§5, test 2) shows whether the deny already refuses making the link. `CreateHardLinkW` opens the
     target for FILE_WRITE_ATTRIBUTES, which a write deny should refuse.
4. **New reparse points.** Any reparse point under the folder that the start walk didn't see (by path and identity) is
   moved aside, the link itself.
5. **New matches.** A match that is neither at a recorded path nor has a recorded identity is new, and is moved aside
   as today.

Whatever can't be moved also puts the folder on the unchecked list (§3b). Whatever can't be moved, whatever was read only in part, and every "moved" or "hard link" line reaches the bot as
structured `endProblems` and `notClean`, as Linux's sweep does (`fencedExecutor`), not only as stderr text. The holder's
notice says the same.

## 3. The after-walk fails closed (change 3)

Today `quarantinePatternMatches` skips whatever the second walk didn't read (`unwalked`). On a peer folder it fails
closed instead, and the order of the walk is what keeps the person's own folders safe:

- **Known folders first.** A known folder is one whose identity is in the known-folder table (§2.2). The after-walk
  reads the known folders first, then the folders the run made.
  - **At its own path:** a known identity at its start path is checked as before.
  - **At another path:** a known identity at another path is one of the person's folders, renamed by the command
    (`ren src src2`). It is still known: it is checked under the known-folder ceiling, said as "<old> was moved to
    <new>", and NEVER moved aside.
  - **A folder swapped in** (a new identity at a known path) isn't known.
- **New folders it didn't read** are moved aside whole. A folder is new only when its identity isn't in the table:
  the run made it.
- **The start's deny-whole folders** keep their records (§2.2) and are checked by identity, not walked.
- **Why the ceiling below, and not a cap on entries.** The reviewer offered a choice: move unread folders aside whole,
  or cap how many entries a peer command may create. NTFS has no live per-account count of entries (its quotas count
  bytes per owner), so a cap on what a command creates could only be checked afterwards, by this same walk. Moving
  aside is the only fail-closed choice that is actually enforced.
- **The ceiling on known folders.** The known folders get their own ceiling of 2,000,000 entries, not the shared
  budget: their size is about what the start walk read, plus whatever the command added inside them. Past the ceiling
  (a command that put millions of files into an existing folder), the person's own folders are NOT moved aside.
  Instead:
  - the call is notClean;
  - the folder goes on the holder's "unchecked" list;
  - every later peer call to it gets no folder until the person has looked (the holder's notice says which folder,
    and why).

## 3b. A move aside that fails also fails closed

Today `quarantineWin` leaves an entry in place, and names it, when its path goes through a link or a move across
drives is over `QUARANTINE_COPY_LIMITS`. The second case is normal for a peer folder on D: with the MOSS home on C:.

- **A failed move puts the folder on the unchecked list.** On a peer folder, any check of §2.3 or §3 whose move aside
  fails (for any reason: a link on the way, the copy limits, a rename error) puts the folder on the same "unchecked"
  list as the ceiling. No later peer call gets that folder until the person has looked, and the holder's notice names
  what was left and why.
- **The list itself.** It is kept in `<mossHome>/run/peer-roots.json` beside the roots' record (§4), so it survives a
  restart. It is cleared only by the person's answer on the holder.
- **The quarantine sits on the folder's own volume, so a move aside is a rename, never a copy.**
  - **Same drive as the MOSS home:** `<mossHome>\quarantine`, as today.
  - **Any other drive:** `<drive>:\.moss-quarantine\<user SID>\`, at the volume's root. It is outside every write root;
    if a write root is the volume root itself, there is no such place, and the call gets no folder.
  - **How it is made:** by the engine, running as the user (never in the sandbox), with a protected DACL that grants
    full control to the user and SYSTEM alone (no inherited entries, nothing for the sandbox group or its accounts).
  - **Checked at every use:** it must be a plain folder (not a reparse point), owned by the user, with exactly that
    DACL. If it isn't (made by someone else first, or changed), it is not used, and the call gets no folder.
  - **What a move costs:** a rename within one volume. Like every move, it is checked from the root down and never
    goes through a link (§2.3).
- **Copying across drives is never used for a peer folder.**

## 4. The grant's lifetime, also across a crash (change 4)

- **Cost of forgetting.** `acl forget <root>` is "one walk of the tree per root", the same walk the first grant pays.
  Patch 0004 measured 21-27 s for an inheritable entry at the top of a 50,829-entry tree. A forget after every call
  would make every peer call pay two walks.
- **When a root is forgotten.** A peer-only root (one that wasn't a root before the peer's first call) is forgotten
  after 10 minutes with no call from that computer, or when the engine stops. It is skipped while any plan in flight
  opens it (`plansInFlight`).
- **Why MOSS checks this itself.** srt-win offers `--unless-held-by-others` only with `--all`: a hold is recorded by
  path, while a root is forgotten by its object.
- **The record.** `<mossHome>/run/peer-roots.json` holds one entry per peer-only root: its path, its identity, the
  computer, the first and last call, and `wasRoot: false`. It is written before the grant and removed after the forget
  succeeds. A root that already was a root (this engine's own `grantedRoots`, seeded from `user status`) is recorded
  with `wasRoot: true` and is never forgotten.
- **At engine start**, before any command, MOSS forgets every recorded peer-only root that is still a persistent root
  in `user status`. It skips one that has become another session's root since (one of this engine's sessions has
  granted it again). A root whose forget fails stays in the record and is tried again at the next start.
- **The residual.** Another MOSS home of the same Windows user, granting the same folder, loses write access there
  for the rest of a command that is running at that moment. Its next command grants the folder again. This is said
  in the code's comment.

## 5. Tests on the Windows runner

0. **A probe** (lands first; nothing else lands before it passes): on NTFS, Bun's bigint lstat keeps `(dev, ino)`
   across a rename and gives a new file a different one. The `ino` equals the low 64 bits of
   `fsutil file queryfileid`. A junction lstats as a reparse point.
1. **The swap:** `ren A\proj proj-old && mkdir A\proj\.git\hooks` (with a hook). Expected:
   - the new `A\proj\.git` is quarantined;
   - `A\proj-old\.git` keeps its contents and identity, and is named as moved;
   - notClean is set, and the exit code is kept.
   A second case renames the root `A` itself: `A` can't be made again, because its parent isn't writable.
2. **The junction swap:** `ren A\proj proj-old && mklink /J A\proj <another repo>`. The junction `A\proj` is moved
   aside (the link itself), and the other repo is untouched.
3. **A hard link beside a held run-later file:** `mklink /H A\sub\.envrc A\.envrc`. It is either refused by the deny
   (the probe's answer is recorded), or moved aside and said.
4. **An after-walk out of budget**, with a test-sized budget: the command makes a tree past the budget and plants a
   hook past it. The unread new folder is moved aside whole, and the hook goes with it. The start's deny-whole
   folders are unchanged.
5. **A cancelled call and a timed-out call:**
   - afterwards, `icacls A /T` shows no per-exec deny entry for the member SID;
   - the lease is released;
   - §2.3 still ran;
   - a later local command writes `A`.
   This needs `wa-win-tasks`.
6. **The forget:** after 10 idle minutes (a test clock), `A` is missing from `user status`'s persistent roots, and its
   DACL equals its start (`icacls /save`, compared). A folder that already was a local bot's root is not forgotten.
   A forget waits while a local command writes the root.
7. **A forget at the next start after a crash:** the engine is killed (its own pid) after a peer call. The next start
   forgets the recorded root before its first command, and the record is emptied.
8. **Junction-held names:** a `.vscode` junction pointing inside a root (its target is write-refused), pointing at the
   root itself (only the name is held, and the root stays writable), and pointing outside (nothing is added).
9. **A known folder renamed:** `ren A\src src2`, with a test-sized budget the after-walk doesn't reach. `A\src2` is
   said as moved and is left in place, contents intact.
10. **A failed move, and the quarantine on D::** the peer folder is on D: (the runner's work drive), with the MOSS home
    on C:.
    - A planted `.git` is moved by a rename into `D:\.moss-quarantine\<SID>\`; that folder's DACL is the user and
      SYSTEM only.
    - A move that is made to fail (a test hook) puts the folder on the unchecked list, and the next peer call gets no
      folder.
    - A pre-made `D:\.moss-quarantine` with another DACL means the call gets no folder.
11. **Units:**
   - a volume that isn't NTFS refuses the folder in words;
   - the 10,000-record cap;
   - the known-folder ceiling leaves the person's folders in place and puts the folder on the unchecked list.

## 6. Order of the work

What was owed once the launcher had it:

1. the probe;
2. the records and checks of §2;
3. §3 and §3b;
4. the structured end problems;
5. §4's record and forgets;
6. `prepare()` in `computers/fenced-executor.ts` admits `windows` on NTFS;
7. the end-to-end tests of §5.

The security page's held-link gap ("Windows junctions untested") is closed by §5 test 8.

## 7. The code

- `fence/peer-folder-windows.ts`: the start record (§2.2) and the after-walk (§2.3, §3), with the file system injected so
  every branch is a unit test. `fence/peer-roots-windows.ts`: the record, the forgets and the unchecked list (§3b, §4).
  `fence/peer-folder-windows-spawner.ts`: the checks before the run, the quarantine (§3b), and the run itself.
  `fence/win-fenced.ts` gains one seam, `identityChecked` (`checkedRootSplit`): rule 4 stamps in the folder exactly the
  held entries the start record holds, and rule 7's path-based belts skip the folder.
- **The probe's answers** (runs 46396271755 and 46421176301): identity, links and the known-folder table as §2 assumes. The
  write deny does NOT refuse a hard link to a held file (`mklink /H h-held .envrc` succeeds), so §2.3's third check is
  needed, and is widened (an addition to §2.3): a held file whose link count grew has its other names,
  held or not, looked for in the folder and moved aside. A pool account
  can also make file and folder symbolic links (the runner has Developer Mode), so every link kind is handled alike.
- **Where it differs:**
  - The chain (§2.3, 1) is checked by the walk itself rather than per record: every folder is read with its identity, a
    folder at a known path with a new identity is a new folder (walked, its held names moved aside), and a link anywhere
    the start didn't see is moved aside. The chain still counts toward the 10,000-record cap. A held path is never
    resolved through a folder on its way that is a link (`lstatClean`).
  - A held entry the command moved into its own temp folder (which the executor removes after the call) is moved into
    the quarantine instead, and said.
  - The file system is read with `GetVolumeInformationW` (and its serial compared with lstat's `dev`, so a volume mounted
    inside the drive is refused), not `fsutil`.
  - The drive-root quarantine is made with `icacls /setowner` to the user (an administrator's new folder may be owned by
    Administrators) and checked at every use through PowerShell's `Get-Acl` SDDL, the path passed in its environment.
  - The person learns of an unchecked folder from the holder's notice in the apps (the executor's `holderNotice`, kinds
    `peer-folder-unchecked` and `peer-folder-not-moved`, fed by the same end problems as Linux's), lists the unchecked
    folders and clears one from their own terminal on this computer (`moss device folders`, `moss device folders clear
    <folder>`: `computer.peerFolders`, the `cli` role only), and a restart of the engine takes the grant back. In either
    desktop app on the Windows environment, **Allow changes again** on the notice opens a local confirmation card.
    The window sends only the notice id (`computer.peerFolders.review`). The engine shows the full folder from the
    unchecked list and clears that entry only after approval. Dismissing a notice leaves access unchanged.
- **After a first review:**
  - Stamp, verify, launch. The start record is taken before the Windows fence waits for a lease and other commands, so
    a local command writing the same folder could rename a held entry in between and leave a decoy at its path. Now the
    recorded held entries are stamped for the command's account first (`srt-win acl stamp`, released after the run),
    every recorded identity (each held entry and each folder on the way) is read again (`verifyStart`), and only then
    is the command launched; anything changed refuses it. After the run, a held entry found at a new path while its
    recorded path holds another entry (a swap) puts the folder on the unchecked list: its inside isn't trusted.
  - A held file's link count is read by its identity wherever it now is (moved with a renamed parent too); a grown file
    whose other names aren't all found in the folder or the call's temp folder puts the folder on the unchecked list.
  - The unchecked list never overwrites a record it can't read, and holds in memory for the engine's run when a write
    fails.
  - The quarantine is, in order: the MOSS home's on the folder's volume; else a folder of the person's own profile on it
    (`<user home>\AppData\Local\MOSS\quarantine`); only for another volume `<drive>:\.moss-quarantine\<SID>`, whose
    `.moss-quarantine` must be owned by the user, SYSTEM or Administrators. Each level's identity is checked again right
    before every rename.
- **After a second review:**
  - A name a command adds to any file (a hard link, to a file inside a held folder too) is found by its link count: every
    plain file's path and identity are recorded at the start, and after the run a file with more than one name at a path
    that didn't hold it then is judged by its other names (below; the person's own names stay). srt-win's write deny already holds
    `FILE_WRITE_ATTRIBUTES` (`acl.rs`, `DenyMask::WriteDeny`), so no launcher change is needed; whether that deny alone
    refuses a hard link to a held file is proven on a runner (the probe's test 7).
  - At most 10,000 entries are moved aside in one after-walk; past that the folder goes on the unchecked list.
  - What is moved aside, and everything under it, gets the person as its owner and the quarantine's protected access
    list (win-close.ts: each entry opened itself, never through a link, never `icacls /T`), so a pool account can't open it
    again by its path. The asking bot isn't told where it went; the person is (`peer-folder-moved-aside`, which also says
    that anything of theirs made there with a held name while the command ran is moved aside too).
  - The person's notice names the calling computer by its name, or "another computer", never a device id.
- **After a third review:**
  - Held names the command made, entries replaced while held, links at a held name and other names for a held file are
    moved FIRST and never count against the move cap; the cap counts only the bulk kinds (new links, hard-linked files,
    unreadable folders), so 10,001 junctions can't spend it before a planted hook.
  - A new name of a multi-name file is judged by its other names (`FindFirstFileNameW` / `FindNextFileNameW`,
    win-close.ts `fileNames`): moved aside when one is held or in a held folder (first, uncounted), or outside the folder
    and the call's temp folder (bulk); left when every other name is in the folder and unheld (a package store in the
    tree). Names that can't be read, or fewer than the link count, move it (fails closed). The cost per new multi-name
    file: one volume lookup, one open of its name list and one call per further name.
  - What is moved aside is closed to the PERSON and SYSTEM (`closedSddl`), so the person opens it, or moves it back,
    without elevation; the notice says so in plain words. One `peer-folder-moved-aside` per folder per hour, as the
    holder's notice; the engine's log line every time.
- **After a fourth review:**
  - A hard link is judged by the file's IDENTITY first: a held file, or another name whose folder on the way is a held
    one (`.git` renamed to `g2` during the run), is held, moved first and uncounted, whatever the spelling. The other
    names are compared with the root's final path too (`GetFinalPathNameByHandleW`, kept in the start record), so a root
    granted through a junction, by an 8.3 spelling or with `\\?\` doesn't read the tree's own names as outside it.
  - The drive-root quarantine's two folders are held open without `FILE_SHARE_DELETE` for the whole after-walk (and
    checked again once held), so neither can be renamed between `qok` and a rename; the base the engine makes gets a
    protected access list (the person, SYSTEM and Administrators in full; signed-in accounts list it and make their own
    `<SID>` folder, this folder only).
  - The after-walk has a time budget, `AFTER_TIME_BUDGET_MS` (two minutes, the default time a command gets): past it the
    walk and the bulk moves stop and the folder goes on the unchecked list, which blocks later calls from other
    computers and tells the person. What is held and was found before it (links at held names, the matches, other names
    for held files, held entries moved out) is still moved, uncounted, under `HELD_TIME_BUDGET_MS` (ten minutes from the
    walk's start; past it, said and unchecked): a planted hook left in place would run at the person's next commit.
  - A folder marked unchecked has its grant taken back as soon as the call lets go of it (queued behind the call), not
    at the idle forget: no other computer may use it, and one take-back costs less than one per call (measured: 6 to
    28 s from 10,000 files; a take-back and re-grant per call is ruled out of the order).
  - The order with the launcher's reap (to be wired in `peerFolderSpawnerWindows` between the run and
    `checkAfter`): the reap confirms no process of the pool member's account remains, THEN the after-walk; when it can't
    confirm, the folder goes unchecked and the walk doesn't run; the folder is marked unchecked before the call lets go
    of its queue (as now); the stamps are restored after the after-walk (as now).
  - The notice says what was moved can run code when the folder is used (git hooks, editor tasks, direnv): move back only
    what you recognise and have looked at.
