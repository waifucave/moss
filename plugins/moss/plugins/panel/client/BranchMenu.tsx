// The branch a session's folder is on, and its menu, which unfolds under it in the column: its name to copy, the branches
// to switch to, and a new one from here. A folder on a commit alone has no name to copy, and the rest. Each is one press; a switch git can't make says why and changes nothing.
import { errorWords } from "@waifucave/moss-plugin-sdk/ui";
import { useState } from "react";
import { notCopied } from "@waifucave/moss-plugin-sdk/ui";
import { IconBranch, IconCopy } from "./icons";
import { S } from "./strings";
import type { BranchMenuProps } from "./types";

/** The branches drawn at once: the field finds the others. */
const SHOWN = 30;

export function BranchMenu({ branch, read, onSwitch, onCopy }: { branch?: string } & BranchMenuProps) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState<Awaited<ReturnType<BranchMenuProps["read"]>>>([]);
  const [find, setFind] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const toggle = () => {
    setProblem(undefined);
    setCopied(false);
    setFind("");
    if (!open) read().then(setAll, () => setAll([]));
    setOpen(!open);
  };
  const go = (name: string, create: boolean) => {
    if (busy) return;
    setBusy(true);
    setProblem(undefined);
    onSwitch(name, create).then(() => setOpen(false), (err: unknown) => setProblem(errorWords(err))).finally(() => setBusy(false));
  };
  const word = find.trim();
  const found = all.filter((b) => b.name !== branch && b.name.toLowerCase().includes(word.toLowerCase()));
  const fresh = word !== "" && !/\s/.test(word) && !all.some((b) => b.name === word);
  return (
    <>
      <button type="button" className="cl-session__row" aria-expanded={open} aria-label={branch === undefined ? S.noBranch : S.branch(branch)} onClick={toggle}>
        <IconBranch />
        <span className="cl-session__name">{branch ?? S.noBranch}</span>
      </button>
      {open && (
        <div className="cl-session__branches">
          {branch !== undefined && (
            <button type="button" className="cl-session__row" onClick={() => { setProblem(undefined); void Promise.resolve(onCopy()).then((ok) => ok === false ? setProblem(notCopied()) : setCopied(true)); }}>
              <IconCopy />
              <span className="cl-session__name">{copied ? S.copied : S.copyBranch}</span>
            </button>
          )}
          <input
            className="cl-session__find" type="text" value={find} placeholder={S.findBranch} aria-label={S.findBranch} spellCheck={false}
            onChange={(e) => setFind(e.target.value)}
          />
          <ul className="cl-session__list cl-session__branch-list">
            {found.slice(0, SHOWN).map((b) => (
              <li key={b.name}>
                <button type="button" className="cl-session__row" disabled={busy || b.elsewhere === true} onClick={() => go(b.name, false)}>
                  <span className="cl-session__name">{b.name}</span>
                  {(b.elsewhere || b.remote) && <span className="cl-session__meta">{b.elsewhere ? S.branchElsewhere : S.branchRemote}</span>}
                </button>
              </li>
            ))}
            {fresh && (
              <li>
                <button type="button" className="cl-session__row" disabled={busy} onClick={() => go(word, true)}>
                  <span className="cl-session__name">{S.newBranch(word)}</span>
                </button>
              </li>
            )}
          </ul>
          {found.length > SHOWN && <p className="cl-session__note" role="status">{S.filterMore}</p>}
        </div>
      )}
      {problem !== undefined && <p className="cl-session__note cl-session__problem" role="alert">{problem}</p>}
    </>
  );
}
