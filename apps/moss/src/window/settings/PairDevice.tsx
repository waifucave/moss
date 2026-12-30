import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
import { windowText } from "../window-text";
import { useEffect, useRef, useState } from "react";
import { bridge } from "../bridge";
import type { PairingRow } from "../../shared/view";
import { PAIR_APPS, pairingQrText, type PairApp } from "./pair-link";
import { qrEncode, qrPath } from "@waifucave/moss-plugin-sdk/qr";
import { HelpMark } from "@waifucave/moss-plugin-sdk/ui";

/** The picture of a pairing's text a phone can scan, drawn here from the text. */
function QrPicture(props: { text: string }) {
  let drawn: { viewBox: string; d: string } | undefined;
  try { drawn = qrPath(qrEncode(props.text), 4); } catch { drawn = undefined; }
  if (drawn === undefined) return null;
  return (
    <svg className="ma2-pair__qr" role="img" aria-label={windowText("moss.bots.scanThisWithTheOtherDeviceS")} viewBox={drawn.viewBox} shapeRendering="crispEdges" data-pair-qr data-qr-text={props.text}>
      {/* No outline: the window draws its icons' svgs with a stroke (window.css), which would fill the gaps a camera reads. */}
      <rect width="100%" height="100%" fill="#fff" stroke="none" />
      <path d={drawn.d} fill="#000" stroke="none" />
    </svg>
  );
}

function CopyPairingText({ text }: { text: string }) {
  const [result, setResult] = useState<"copied" | "failed">();
  useEffect(() => { setResult(undefined); }, [text]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setResult("copied");
    } catch { setResult("failed"); }
  };
  return <>
    <button type="button" className="text-button" data-pair-copy onClick={() => void copy()}>{windowText("moss.bots.copyPairingText")}</button>
    {result && <span role="status">{result === "copied" ? windowText("moss.bots.pages.copied") : windowText("moss.bots.pairCopyFailed")}</span>}
  </>;
}

/** Pairing another device without an account (spec §8.1): show a code here (and a picture of it for a phone), or enter the code
 *  the other device shows. The joiner shows the comparison words while the host approves its sealed card. */
export function PairDevice(props: { pairing: PairingRow | undefined; chat?: boolean }) {
  const p = props.pairing;
  const [code, setCode] = useState("");
  const [why, setWhy] = useState<string | undefined>(undefined);
  // The QR is a link the phone's own Camera can open, in the app the person picks (the code itself doesn't say which).
  const [phoneApp, setPhoneApp] = useState<PairApp>("moss");
  // Either ask can take a while (joining dials the other device): meanwhile neither is asked again.
  const [asking, setAsking] = useState(false), busy = useRef(false);
  const run = (ask: () => Promise<{ ok: true } | { ok: false; why: string }>): void => {
    if (busy.current) return;
    busy.current = true;
    setAsking(true);
    setWhy(undefined);
    void ask().then((x) => setWhy(x.ok ? undefined : x.why)).finally(() => { busy.current = false; setAsking(false); });
  };
  // The code's own clock: it stops working at its expiry whether or not the engine has said so.
  const [now, setNow] = useState(() => Date.now());
  const ticking = p !== undefined && p.ended === undefined && p.checking !== true && p.expiresAt !== undefined;
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ticking, p?.expiresAt]);
  const lapsed = ticking && p.expiresAt! <= now;
  if (props.chat && (p?.ended || lapsed)) {
    return <p className="ma2-pair__result" role="status" data-pair-ended><bdi>{p?.ended ?? windowText("moss.bots.pairingExpired")}</bdi></p>;
  }
  return (
    <div className="ma2-pair" data-pairing data-active={p ? "" : undefined}>
      <h3 className={p === undefined ? "cl-settings__subhead" : "small"}>{windowText("moss.bots.pairADevice")}<HelpMark text={windowText("moss.bots.dynamic.pairing")} /></h3>
      {p === undefined ? (
        <>
          <div className="ma2-pair__row">
            <button type="button" className="cl-settings__button" data-pair-begin disabled={asking} onClick={() => run(() => bridge().pairBegin())}>{windowText("moss.bots.showACode")}</button>
            <form className="ma2-pair__row" onSubmit={(e) => { e.preventDefault(); const typed = code.trim(); if (typed !== "" && !busy.current) { run(() => bridge().pairJoin(typed)); setCode(""); } }}>
              <input className="cl-settings__input" autoComplete="off" type="password" maxLength={4096} aria-label={windowText("moss.bots.codeFromAnotherDevice")} placeholder={windowText("moss.bots.codeFromAnotherDevice")} value={code} disabled={asking} onChange={(e) => setCode(e.target.value)} data-pair-code />
              <button type="submit" className="cl-settings__button" data-pair-join disabled={asking || code.trim() === ""}>{windowText("moss.bots.join")}</button>
            </form>
          </div>
        </>
      ) : (
        <div className="ma2-pair__body" role="status">
          {p.ended !== undefined ? <p>{p.ended}</p> : p.joining ? (
            <p className="muted small" data-pair-checking>{windowText("moss.bots.waitingForApprovalOn")} <bdi>{p.peerName ?? windowText("moss.bots.theOtherDevice")}</bdi>.<br /><strong>{p.words?.join(" ")}</strong></p>
          ) : p.checking === true ? (
            <p className="muted small" data-pair-checking>{windowText("moss.bots.compareTheFourWordsOnTheCard")} {p.peerName ?? windowText("moss.bots.theOtherDevice")}.</p>
          ) : lapsed ? (
            <p className="muted small" data-pair-lapsed>{windowText("moss.bots.theCodeStoppedWorkingShowANew")}</p>
          ) : (
            <>
              {p.note !== undefined ? <p className="muted small" role="alert" data-pair-note>{p.note}</p> : null}
              {p.code && <p className="ma2-pair__code" data-pair-shown><code>{p.code}</code></p>}
              {p.qr && <div className="ma2-pair__text">
                <div className="ma2-pair__copy"><span className="muted small">{windowText("moss.bots.pairingText")}</span><CopyPairingText text={p.qr} /></div>
                <p className="ma2-pair__code" data-pair-text><code>{p.qr}</code></p>
              </div>}
              {p.qr && <>
                <div className="cl-settings__segmented" role="radiogroup" aria-label={windowText("moss.bots.whichAppIsOnThePhone")} data-pair-app={phoneApp}
                  onKeyDown={e => {
                    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
                    e.preventDefault();
                    const next = phoneApp === "moss" ? "code" : "moss";
                    setPhoneApp(next);
                    e.currentTarget.querySelector<HTMLButtonElement>(`[data-pair-app-choice="${next}"]`)?.focus();
                  }}>
                  {PAIR_APPS.map(a => <button key={a.app} type="button" role="radio" className="cl-settings__segment"
                    tabIndex={a.app === phoneApp ? 0 : -1} aria-checked={a.app === phoneApp}
                    data-pair-app-choice={a.app} onClick={() => setPhoneApp(a.app)}>{a.name}</button>)}
                </div>
                <QrPicture text={pairingQrText(phoneApp, p.qr)} />
              </>}
              <p className="muted small">{p.qr ? p.code ? windowText("moss.bots.scanWithYourPhoneSCameraOr") : windowText("moss.bots.scanWithYourPhoneSCamera") : windowText("moss.bots.enterTheCodeOnTheOtherDevice")}</p>
              {p.expiresAt !== undefined ? <p className="muted small" data-pair-expiry>{windowText("moss.bots.named.expiry", { time: new Date(p.expiresAt).toLocaleTimeString(windowLanguage(), { hour: "numeric", minute: "2-digit" }) })}</p> : null}
            </>
          )}
          <div className="ma2-pair__actions">
            <button type="button" className="cl-settings__button" data-pair-cancel onClick={() => { setWhy(undefined); void bridge().pairCancel(); }}>{p.ended !== undefined || lapsed ? windowText("moss.bots.oK") : windowText("moss.bots.cancel")}</button>
          </div>
        </div>
      )}
      {why !== undefined ? <p className="add__note" role="alert">{why}</p> : null}
    </div>
  );
}
