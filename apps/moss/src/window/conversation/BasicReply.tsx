import { useContext, useRef, useState } from "react";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { faceAccentPaint } from "@waifucave/moss-plugin-sdk/ui/faces";
import { safeLink, targetOf } from "../../../../../plugins/moss/plugins/conversation/client/links";
import type { FenceBlock } from "../../../../../plugins/moss/plugins/conversation/client/Markdown";
import { AccentContext } from "../../../../../plugins/moss/plugins/conversation/client/openui/block-context";
import { deltaX, fitZoom, parseBasicReply, project, type Photo, type Place } from "../../shared/basic-reply";
import type { Message } from "../../shared/view";
import { bridge } from "../bridge";

function Places({ places }: { places: Place[] }) {
  const [picked, pick] = useState(0);
  const [zoom, setZoom] = useState(() => fitZoom(places));
  const [tiles, show] = useState<Record<string, string>>({});
  const [requested, request] = useState(false);
  const [loading, wait] = useState(false);
  const serial = useRef(0);
  const [nativeFailed, nativeFailure] = useState(false);
  const mac = navigator.platform?.startsWith("Mac") && !!bridge().showPlaces;
  const center = project(places[picked]!, zoom);
  center.x %= 2 ** zoom;
  const move = (index: number, level: number, load = requested) => {
    pick(index); setZoom(level);
    if (!load) return;
    request(true); wait(true); show({});
    const ticket = ++serial.current;
    const { x, y } = project(places[index]!, level);
    void (bridge().streetTiles?.(level, x % 2 ** level, y) ?? Promise.resolve({})).catch(() => ({})).then(result => {
      if (ticket === serial.current) { show(result); wait(false); }
    });
  };
  return <div className="basic-map">
    <div className="basic-map__view" role="group" aria-label="Map of places">
      {Object.entries(tiles).map(([key, url]) => {
        const [x, y] = key.split(",").map(Number);
        return <img alt="" key={key} src={url} draggable={false} style={{ left: `calc(50% + ${(x! - center.x) * 256}px)`, top: `calc(50% + ${(y! - center.y) * 256}px)` }} />;
      })}
      {places.map((p, i) => {
        const point = project(p, zoom);
        return <button key={i} type="button" className="basic-map__pin" aria-label={p.title} aria-pressed={i === picked}
          tabIndex={-1} style={{ left: `calc(50% + ${256 * deltaX(point.x - center.x, zoom)}px)`, top: `calc(50% + ${256 * (point.y - center.y)}px)` }}
          onClick={() => move(i, zoom)}>{i+1}</button>;
      })}
      <div className="basic-map__zoom">
        <button type="button" aria-label="Zoom in" disabled={zoom === 18} onClick={() => move(picked, zoom + 1)}><MossIcon name="plus" size={18} /></button>
        <button type="button" aria-label="Zoom out" disabled={zoom === 1} onClick={() => move(picked, zoom - 1)}><MossIcon name="minus" size={18} /></button>
      </div>
      {Object.keys(tiles).length > 0 && <button className="basic-map__source" type="button" onClick={() => void bridge().openLink("https://www.openstreetmap.org/copyright")}>© OpenStreetMap contributors</button>}
    </div>
    {mac && !nativeFailed && <button className="basic-map__native" type="button" onClick={async e => {
      if (e.nativeEvent.isTrusted && !await bridge().showPlaces?.(places).catch(() => false)) nativeFailure(true);
    }}>Explore in Apple Maps <MossIcon name="open" size={14} /></button>}
    {!Object.keys(tiles).length && <button type="button" className="text-button" data-load-streets="" disabled={loading} onClick={() => move(picked, zoom, true)}>
      {loading ? "Loading streets" : requested ? "Streets unavailable · Try again" : "Show streets with OpenStreetMap"}
    </button>}
    {places.map((p,i) => <button key={i} type="button" className="basic-row" aria-pressed={i === picked} onClick={() => move(i, zoom)}>
      <b>{i + 1}</b><span>{p.title}{p.caption && <small>{p.caption}</small>}</span>
    </button>)}
  </div>;
}

function Photos({ photos, message, bot }: { photos: Photo[]; message: Message; bot: string }) {
  const [index, setIndex] = useState(0);
  const [missing, setMissing] = useState(false);
  const i = Math.min(index, photos.length - 1);
  const photo = photos[i]!;
  const file = message.files?.find(f => f.n === photo.file && f.kind === "image");
  const title = photo.title ?? file?.name ?? "Photo";
  const strip = useRef<HTMLDivElement>(null);
  const go = (n: number) => {
    const next = (n + photos.length) % photos.length;
    setMissing(false); setIndex(next);
    const el = strip.current;
    const slide = el?.children[next] as HTMLElement | undefined;
    if (el && slide && el.scrollTo) el.scrollTo({ left: slide.offsetLeft - (el.clientWidth - slide.clientWidth) / 2 });
  };
  return <div className="basic-photos" role="group" aria-label="Photos" onKeyDown={e => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); go(i + (e.key === "ArrowRight" ? 1 : -1)); }
  }}>
    <div className="basic-photos__track" ref={strip} onScroll={e => {
      const el = e.currentTarget;
      const first = el.firstElementChild as HTMLElement | null;
      const step = (el.children[1] as HTMLElement | undefined)?.offsetLeft;
      if (!first || !step) return;
      const offset = (el.clientWidth - first.clientWidth) / 2;
      const next = Math.min(photos.length - 1, Math.max(0, Math.round((el.scrollLeft + offset) / step)));
      if (next !== i) { setMissing(false); setIndex(next); }
    }}>
      {photos.map((item, n) => {
        const image = message.files?.find(f => f.n === item.file && f.kind === "image");
        const label = item.title ?? image?.name ?? "Photo";
        return <button className="basic-photos__open" type="button" key={n} aria-label={n === i ? `Open ${label}` : `Show ${label}`} onClick={async e => {
          if (!e.nativeEvent.isTrusted) return;
          if (n !== i) { go(n); return; }
          if (image?.seq === undefined) return;
          const result = await bridge().openReplyFile?.(bot, image.seq, item.file, "open").catch(() => undefined);
          if (!result?.ok) setMissing(true);
        }}>{image?.preview ? <img alt={label} src={image.preview} /> : "Photo unavailable"}</button>;
      })}
    </div>
    {missing && <small role="alert">Couldn’t open this photo.</small>}
    <div className="basic-photos__footer">
      <span aria-live="polite"><strong>{title}</strong>{photo.caption && <small>{photo.caption}</small>}</span>
      {photos.length > 1 && <><button type="button" aria-label="Previous photo" onClick={() => go(i-1)}><MossIcon name="chevron-left" size={18} /></button>
        <small>{i+1} / {photos.length}</small><button type="button" aria-label="Next photo" onClick={() => go(i+1)}><MossIcon name="chevron-right" size={18} /></button></>}
    </div>
  </div>;
}

/** `replied`: what the person said next; the option of a choice they took stays marked. */
export function BasicReply({ fence, message, bot, replied }: { fence: FenceBlock; message: Message; bot: string; replied?: string }) {
  const accent = useContext(AccentContext);
  const paint = accent && faceAccentPaint(accent);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(false);
  if (!fence.closed && fence.streaming) return null;
  const block = parseBasicReply(fence.code);
  if (!block) return <>{fence.fallback}</>;
  const live = fence.streaming || busy;
  return <section className="cl-conv-ui basic-reply" data-part={block.type} data-accent={accent}
    data-ink={paint?.ink} data-light={paint?.light} data-dark={paint?.dark}>
    {block.type === "choices" && <div className="cl-conv-ui__buttons">{block.items.map((text,i) =>
      <button type="button" className="cl-conv-ui__button" data-variant="secondary" key={i} disabled={live || !fence.onAction} aria-pressed={i === block.items.indexOf(replied ?? "") || undefined}
        onClick={e => { if (e.nativeEvent.isTrusted) fence.onAction?.(text); }}><span>{text}</span>{i === block.items.indexOf(replied ?? "") && <MossIcon name="check" size={16} />}</button>)}</div>}
    {block.type === "links" && block.items.map(({title,caption,url},i) => {
      const href = safeLink(url);
      return <button type="button" className="basic-row" key={i} title={href} disabled={live || !href}
        onClick={e => { if (e.nativeEvent.isTrusted && href) fence.onOpenLink?.(href); }}>
        <span>{title}{caption && <small>{caption}</small>}<small dir="ltr">{href && targetOf(href)}</small></span><MossIcon name="open" size={16} />
      </button>;
    })}
    {block.type === "session" && <button type="button" className="basic-row" disabled={live} onClick={async e => {
      if (!e.nativeEvent.isTrusted) return;
      setBusy(true); setFailure(false);
      const ok = await bridge().openCodingSession?.(block.id).catch(() => false);
      setFailure(!ok); setBusy(false);
    }}><span>{block.title}<small>{busy ? "Opening MOSS Code" : "Open in MOSS Code"} · <bdi>{block.id}</bdi></small></span><MossIcon name="chevron-right" size={16} /></button>}
    {failure && <small role="alert">Couldn’t open this session.</small>}
    {block.type === "photos" && <Photos photos={block.items} message={message} bot={bot} />}
    {block.type === "map" && <Places places={block.items} />}
  </section>;
}
