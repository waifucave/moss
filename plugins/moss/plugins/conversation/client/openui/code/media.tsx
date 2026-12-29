import { windowText } from "../../window-text";
import { MossIcon, type MossIconName } from "@waifucave/moss-plugin-sdk/ui";
import { useContext, useEffect, useRef, useState } from "react";
import { safeAsset } from "../../links";
import { BlockContext, ReplyPictures, SpeechTurns } from "../block-context";
import { type RenderProps, words } from "../components";
import { InlineText } from "../inline";
import { Carousel, Source, button, entries, group, list, row } from "./common";

function PictureView({ picture }: { picture: Record<string, unknown> }) {
  const files = useContext(ReplyPictures);
  const { live } = useContext(BlockContext);
  const [large, expand] = useState(false);
  const file = files.find(f => f.name === picture.file && f.kind === "picture" && f.state === "ok");
  const [local, choose] = useState("");
  useEffect(() => () => { if (local) URL.revokeObjectURL(local); }, [local]);
  const src = safeAsset(file?.previewUrl) || local;
  const alt = words(picture.alt) || words(picture.file);
  const chooser = useRef<HTMLInputElement>(null);
  return <div className={group} data-expanded={large || undefined}>
    {src ? <button className="cl-code-picture" type="button" disabled={live} aria-expanded={large}
      onClick={() => expand(!large)}><img src={src} alt={alt} /></button> :
      <div className={row}>
        <small>{windowText("moss.conversation.ui.previewUnavailable")}</small>
        <button type="button" className={button} disabled={live} onClick={() => chooser.current?.click()}>{windowText("moss.conversation.ui.chooseImage")}</button>
        <input hidden ref={chooser} data-picture={words(picture.file)} type="file" accept="image/png,image/jpeg,image/webp,image/gif" disabled={live}
          onChange={e => {
            const picked = e.target.files?.[0];
            if (picked && ["image/png", "image/jpeg", "image/webp", "image/gif"].includes(picked.type)) choose(URL.createObjectURL(picked));
          }} />
      </div>}
    <span>{alt} {local ? <button type="button" className={button} disabled={live} onClick={() => { choose(""); expand(false); }}>{windowText("moss.conversation.ui.removeLocalImage")}</button> : <Source url={picture.source} />}</span>
  </div>;
}

function Gallery({ props }: RenderProps) {
  const slides = entries(props.pictures).map((picture, i) => <PictureView key={words(picture.file) || i} picture={picture} />);
  return props.mode === "carousel" ? <Carousel slides={slides} /> : <div className="cl-code-grid">{slides}</div>;
}

const icons = new Map<string, MossIconName>([
  ["book", "book"], ["place", "location"], ["person", "account"], ["package", "cube"],
  ["event", "calendar"], ["code", "code"],
]);
function Entity({ props }: RenderProps) {
  const icon = icons.get(words(props.icon)) ?? "book";
  return <details className="cl-code-entity">
    <summary><MossIcon name={icon} size={16} /> {words(props.title)}</summary>
    <InlineText text={words(props.detail)} /> <Source url={props.url} />
  </details>;
}

function Pronounce({ props }: RenderProps) {
  const block = useContext(BlockContext);
  const turns = useContext(SpeechTurns);
  const current = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => current.current?.abort(), []);
  const [status, say] = useState("");
  const phrase = words(props.phrase);
  const language = words(props.language).toLowerCase();
  const unavailable = windowText("moss.conversation.dynamic.voiceUnavailable");
  return <div className={group}>
    <strong>{phrase}</strong>
    <div className={row}>
      <button type="button" className={button} disabled={block.live || status === windowText("moss.conversation.dynamic.playing")} onClick={e => block.press(e, phrase, async () => {
        if (!turns || current.current) return say(unavailable);
        const controller = new AbortController();
        current.current = controller;
        const { signal } = controller;
        try {
          const synth = window.speechSynthesis;
          const voices = synth.getVoices().filter(v => v.localService);
          const voice = voices.find(v => v.lang.toLowerCase() === language) ??
            voices.find(v => v.lang.toLowerCase().split("-")[0] === language.split("-")[0]);
          if (!voice) return say(unavailable);
          const utterance = new SpeechSynthesisUtterance(phrase);
          utterance.voice = voice;
          utterance.lang = voice.lang;
          say(windowText("moss.conversation.dynamic.playing"));
          const turn = await turns.take("device/speech", { signal });
          try {
            if (signal.aborted) return;
            await new Promise<void>((resolve, reject) => {
              const stop = () => {
                if (current.current !== controller) return;
                synth.cancel();
                reject();
              };
              signal.addEventListener("abort", stop, { once: true });
              void turn.lost.then(stop);
              utterance.onend = () => resolve();
              utterance.onerror = () => reject();
              synth.speak(utterance);
            });
            if (!signal.aborted) say("");
          } finally {
            current.current = undefined;
            await turn.done();
          }
        } catch { if (!signal.aborted) say(unavailable); }
        finally { if (current.current === controller) current.current = undefined; }
      })}>{windowText("moss.conversation.ui.listen")}</button>
      {words(props.cue)} <output>{status}</output>
    </div>
  </div>;
}

function Video({ props }: RenderProps) {
  const { live } = useContext(BlockContext);
  const [src, set] = useState("");
  const [duration, durationOf] = useState(0);
  const [failed, fail] = useState(false);
  const chooser = useRef<HTMLInputElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  useEffect(() => () => { if (src) URL.revokeObjectURL(src); }, [src]);
  return <div className={group}>
    <strong>{words(props.title)}</strong>
    <div className={row}>
      <button type="button" className={button} disabled={live} onClick={() => chooser.current?.click()}>{windowText("moss.conversation.ui.chooseLocalVideo")}</button><input ref={chooser} hidden type="file" accept="video/*" disabled={live}
        onChange={e => {
          const file = e.target.files?.[0];
          if (!file) return;
          durationOf(0);
          fail(false);
          set(URL.createObjectURL(file));
        }} />
      <Source url={props.source}>{windowText("moss.conversation.ui.openVideo")}</Source>
    </div>
    {src && <video ref={player} src={src} controls preload="metadata" onLoadedMetadata={e => durationOf(e.currentTarget.duration)} onError={() => fail(true)} />}
    {failed && <small>{windowText("moss.conversation.ui.playbackUnavailable")}</small>}
    <div className={row}>{list(props.seconds).map((s, i) => typeof s === "number" && s >= 0 &&
      <button key={i} type="button" className={button} disabled={live || !duration || s > duration || failed}
        onClick={() => { if (player.current) player.current.currentTime = s; }}>{Math.floor(s/60)}:{String(Math.floor(s%60)).padStart(2, "0")}</button>)}</div>
    {props.transcript && <details><summary>{windowText("moss.conversation.ui.transcript")}</summary>{words(props.transcript)}</details>}
  </div>;
}
export const mediaTools = { Gallery, Entity, Pronounce, Video, Picture: () => null };
