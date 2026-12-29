// A service the person sets up once, by hand (Google, GitHub, Slack), on its plugin's page in Settings, in MOSS and MOSS Code alike: Turn on, the steps its
// manifest names, its fields and its sign-ins, in the places the steps speak of. The steps are the plugin SDK's list, the same as on MOSS Code's Plugins page.
import { errorWords } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { GUIDE_WORDS, GuideSteps } from "@waifucave/moss-plugin-sdk/guide-steps";
import type { SetUpDoor, SetUpPlugin } from "./door";
import { Row, Subhead } from "./rows";
import { S } from "./strings";
import type { SettingsPlugin } from "./types";

/** How often its sign-ins are read again while one is still open: a sign-in ends in the browser. */
const LOOK_MS = 3_000;

/** What its manifest and its sign-ins say; undefined until read, null for a plugin with no steps. */
export function useSetUp(door: SetUpDoor | undefined, id: string, enabled: boolean): { of: SetUpPlugin | null | undefined; read: () => void } {
  const [of, setOf] = useState<SetUpPlugin | null | undefined>(undefined);
  const read = useCallback(() => { if (door === undefined) setOf(null); else void door.read(id).then((r) => setOf(r ?? null), () => setOf(null)); }, [door, id]);
  useEffect(read, [read, enabled]);
  const waits = enabled && of !== undefined && of !== null && of.signs && (of.signIns.length === 0 || of.signIns.some((a) => a.state !== "signed-in"));
  useEffect(() => {
    if (!waits) return;
    const t = setInterval(read, LOOK_MS);
    return () => clearInterval(t);
  }, [waits, read]);
  return { of, read };
}

export function SetUp({ plugin, door, of, read, children }: { plugin: SettingsPlugin; door: SetUpDoor; of: SetUpPlugin; read: () => void; /** Its fields. */ children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ at: string; text: string } | undefined>(undefined);
  const act = (at: string, work: () => Promise<string | undefined>): void => {
    if (busy) return;
    setBusy(true); setNote(undefined);
    void work().then((text) => { if (text !== undefined) setNote({ at, text }); }, (err: unknown) => setNote({ at, text: err instanceof Error && err.message !== "" ? errorWords(err) : S.choiceFailed(plugin.name) }))
      .then(() => { setBusy(false); read(); });
  };
  return (
    <>
      <Row label={plugin.enabled ? S.setUpIsOn : S.setUpIsOff} {...(note?.at === "on" ? { detail: note.text } : {})}>
        <button type="button" className="cl-settings__button" aria-busy={busy} data-set-up-on onClick={() => act("on", () => door.turn(plugin.id, !plugin.enabled))}>{plugin.enabled ? S.setUpTurnOff : S.setUpTurnOn}</button>
      </Row>
      <Subhead title={GUIDE_WORDS.title} />
      <GuideSteps steps={of.guide} onOpen={(url) => door.openLink(url)} className="cl-settings__note cl-settings__steps" linkClassName="cl-settings__link" />
      <Subhead title={S.pluginSettings} />
      {children}
      {plugin.enabled && of.signs ? (
        <>
          <Subhead title={S.setUpSignIns} />
          {of.signIns.length === 0 ? <p className="cl-settings__note" role="status">{S.setUpAsking(plugin.name)}</p> : null}
          {of.signIns.map((a) => {
            const at = `sign-in ${a.index}`, name = a.name ?? plugin.name, signedIn = a.state === "signed-in";
            const now = signedIn ? a.account ?? S.setUpSignedIn : a.state === "refreshing" ? S.setUpFinish : a.state === "expired" ? S.setUpEnded : a.reason ?? S.setUpSignedOut;
            return (
              <Row key={a.index} label={name} detail={note?.at === at ? note.text : now}>
                <button type="button" className="cl-settings__button" aria-busy={busy} aria-label={signedIn ? S.setUpSignOutOf(name) : S.setUpSignInTo(name)} data-set-up-sign-in={a.index}
                  onClick={() => act(at, () => (signedIn ? door.signOut(plugin.id, a.index) : door.signIn(plugin.id, a.index)))}>{signedIn ? S.setUpSignOut : S.setUpSignIn}</button>
              </Row>
            );
          })}
        </>
      ) : null}
    </>
  );
}
