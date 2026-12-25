// The two small programs a sandboxed command finds in place of the GitHub CLI's and git's own way to github.com. Neither has a sign-in or a network:
// each writes what it was asked into the session's own folder (`$MOSS_GH_ASKS`), waits for the engine's answer in the engine's folder (`$MOSS_GH_ANSWERS`,
// which a command can only read) and runs that answer, a few lines of shell, inside the sandbox. So every file a call names is read and written by the
// sandbox's side. One text for macOS, Linux and Git Bash.
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

const ASK = `# Asks the engine and runs its answers. \`d\`: the ask's own folder; \`s\`: the engine's folder for it.
[ -n "\${MOSS_GH_ASKS:-}" ] && [ -n "\${MOSS_GH_ANSWERS:-}" ] || { echo "moss: gh works inside a session's own commands." >&2; exit 1; }
mkdir -p "$MOSS_GH_ASKS" && d=$(mktemp -d "$MOSS_GH_ASKS/XXXXXXXXXX") || exit 1
s="$MOSS_GH_ANSWERS/\${d##*/}"
turn=0
ask() {
  turn=$((turn + 1)); : > "$d/ask$turn.new"; mv "$d/ask$turn.new" "$d/ask$turn"
  waited=0
  while [ ! -e "$s/say$turn" ]; do
    sleep 0.05; waited=$((waited + 1))
    if [ $waited -gt 100 ] && [ ! -d "$s" ]; then echo "moss: no answer from MOSS for this GitHub call." >&2; exit 1; fi
  done
  . "$s/say$turn"
}
`;
const GH = `#!/bin/sh
# MOSS: gh inside the sandbox. The engine runs the real one with the person's sign-in; see ask.sh beside this.
here=$(dirname "$0"); . "$here/ask.sh"
trap 'rm -rf "$d"' EXIT; trap 'exit 130' INT TERM HUP
: > "$d/args"; for a in "$@"; do printf '%s\\0' "$a" >> "$d/args"; done
printf '%s' "\${GH_REPO:-}" > "$d/repo"
if git rev-parse --git-dir >/dev/null 2>&1; then
  git config --get-regexp '^remote\\..*\\.(url|gh-resolved)$' > "$d/remotes" 2>/dev/null
  git symbolic-ref --short -q HEAD > "$d/branch" 2>/dev/null
fi
while :; do ask; done
`;
const GIT = `#!/bin/sh
# MOSS: git's way to github.com inside the sandbox (its addresses are given here by the session's settings). The engine keeps a copy of the repository,
# fetched with the person's sign-in; git talks to that copy. A push is a pack of what is new, which the engine sends on.
here=$(dirname "$0"); . "$here/ask.sh"
trap 'rm -rf "$d"' EXIT; trap 'exit 130' INT TERM HUP
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
printf '%s' "$2" > "$d/address"; printf '%s' "\${MOSS_GH_REFS:-}" > "$d/refs"
while read -r line; do
  case $line in
  capabilities) printf 'connect\\n\\n' ;;
  "connect git-upload-pack")
    echo fetch > "$d/what"; ask
    echo; git -c safe.directory='*' upload-pack "$copy"; exit $? ;;
  "connect git-receive-pack")
    echo fetch > "$d/what"; ask
    t="$d/mine"; git init -q --bare "$t" || exit 1
    echo "$copy/objects" > "$t/objects/info/alternates"
    git -c safe.directory='*' -C "$copy" for-each-ref --format='create %(refname) %(objectname)' | git -C "$t" update-ref --stdin || exit 1
    MOSS_GH_PUSH="$d"; export MOSS_GH_PUSH
    echo; git -c core.hooksPath="$here/hooks" receive-pack "$t"; exit $? ;;
  "") exit 0 ;;
  *) exit 1 ;;
  esac
done
`;
const RECEIVE = `#!/bin/sh
# MOSS: what a push brought, handed to the engine: the branches it moves and the objects GitHub doesn't have.
d=$MOSS_GH_PUSH; s="$MOSS_GH_ANSWERS/\${d##*/}"
cat > "$d/moves"
{ while read -r old new ref; do case $new in *[!0]*) echo "$new" ;; esac; done < "$d/moves"; echo --not; git for-each-ref --format='%(objectname)'; } > "$d/wants"
# (Only branches taken away: nothing new to send.)
if [ "$(head -n 1 "$d/wants")" != --not ]; then git pack-objects --revs --stdout -q < "$d/wants" > "$d/pack" || exit 1; fi
echo push > "$d/what"
: > "$d/ask2.new"; mv "$d/ask2.new" "$d/ask2"
while [ ! -e "$s/say2" ]; do sleep 0.05; done
. "$s/say2"
`;

export const STAND_INS: Readonly<Record<string, string>> = { "ask.sh": ASK, gh: GH, "git-remote-moss": GIT, "hooks/pre-receive": RECEIVE };

/** Puts them into the engine's folder (`<home>/github/bin`), each swapped in whole. */
export async function placeStandIns(bin: string, os: "macos" | "linux" | "windows", bash?: string): Promise<void> {
  // (`template`: empty. git copies its sample hooks into a new repository, and no command of a session writes into `.git/hooks`.)
  for (const d of ["hooks", "template"]) await mkdir(join(bin, d), { recursive: true, mode: 0o755 });
  const files: Record<string, string> = { ...STAND_INS };
  // PowerShell and cmd find `gh.cmd`, which hands over to the same script.
  if (os === "windows" && bash !== undefined) files["gh.cmd"] = `@"${bash}" "%~dp0gh" %*\r\n`;
  for (const [name, text] of Object.entries(files)) {
    const at = join(bin, name);
    if (await readFile(at, "utf8").catch(() => undefined) === text) continue;
    const next = `${at}.${process.pid}.new`;
    await writeFile(next, text, { mode: 0o755 });
    await chmod(next, 0o755);
    await rename(next, at);
  }
}
