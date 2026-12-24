// "Preview your app instead?" on an empty page: looks for the session's web servers once the person asks, and lists them. One of this environment opens with a press;
// one of another environment too, as the live picture of its page there, and says where it runs. One only the session's commands reach can't be opened, and says so.
import { useEffect, useRef, useState } from "react";
import { S } from "./strings";

/** A server as the panel lists it: `elsewhere` names the environment it is on, `inside` is one only the session's own commands reach. */
export interface FoundServer { url: string; title: string; elsewhere?: string; inside?: boolean }
export interface Found { servers: readonly FoundServer[]; notice?: string }

/** An address as a person says it: `localhost:5173`. */
export const addressOf = (url: string): string => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

export function Servers({ look, onOpen }: { look: () => Promise<Found>; onOpen: (server: FoundServer) => void }) {
  const [state, setState] = useState<Found | "looking" | undefined>(undefined);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const detect = () => {
    if (state === "looking") return;
    setState("looking");
    look().then((found) => { if (live.current) setState(found); }, () => { if (live.current) setState({ servers: [], notice: S.servers.failed }); });
  };
  const found = state === "looking" ? undefined : state;
  return (
    <div className="cl-browser__servers">
      {found !== undefined && found.servers.length > 0 && (
        <ul className="cl-browser__server-list" aria-label={S.servers.list}>
          {found.servers.map((s) => {
            const about = s.inside === true ? S.servers.inside : s.elsewhere !== undefined ? S.servers.elsewhere(s.title, s.elsewhere) : s.title;
            const words = <><span className="cl-browser__server-address">{addressOf(s.url)}</span><span className="cl-browser__server-title">{about}</span></>;
            return <li key={s.url}>{s.inside !== true ? <button type="button" className="cl-browser__server" onClick={() => onOpen(s)}>{words}</button> : <div className="cl-browser__server">{words}</div>}</li>;
          })}
        </ul>
      )}
      <p className="cl-browser__detect">
        <span role="status">{state === undefined ? S.servers.question : state === "looking" ? S.servers.looking : found!.notice ?? (found!.servers.length === 0 ? S.servers.none : "")}</span>
        <button type="button" className="cl-browser__detect-button" aria-disabled={state === "looking" || undefined} onClick={detect}>{found === undefined ? S.servers.detect : S.servers.again}</button>
      </p>
    </div>
  );
}
