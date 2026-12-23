// The page a running command serves, beside it: a press opens it in the panel's browser; one that can't be opened from here says where it is.
import { S } from "./strings";
import type { SessionTaskRow } from "./types";

/** An address as a person says it: `localhost:5173`. */
const addressOf = (url: string): string => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

export function Server({ at, onOpen }: { at: NonNullable<SessionTaskRow["server"]>; onOpen?: (url: string) => void }) {
  const address = addressOf(at.url);
  if (at.elsewhere === undefined && !at.inside && onOpen) return <button type="button" className="cl-session__link" title={S.openServer(address)} onClick={() => onOpen(at.url)}>{address}</button>;
  return <span className="cl-session__meta">{at.inside ? S.serverInside(address) : at.elsewhere === undefined ? address : S.serverElsewhere(address, at.elsewhere)}</span>;
}
