// The chrome around the live page: back, forward, reload and the address bar on top, the frame the browser's live
// view fills, and the annotate tools in a strip of their own below the frame.
//
// The live view is a native view the browser draws above all of the page's DOM, at the frame's place on screen, so
// nothing of this panel ever sits over the frame: the failure notice is a line above it, the annotate tools a strip
// below it, and nothing here is positioned out of the flow. Inside the frame there is only the placeholder, or the
// paused tab's last picture, and only while the browser's view is not on screen (no tab, the tab not shown yet, or
// the live view in another panel; the paused mark is a line above the frame).
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { BEZEL, KINDS } from "./device";
import { MossIcon } from "@waifucave/moss-plugin-sdk/ui";
import { IconAlert, IconBack, IconBox, IconDevice, IconForward, IconMore, IconPage, IconPause, IconPen, IconPointer, IconReload, IconRotate, IconScreen, IconStop, IconText } from "./icons";
import { Servers } from "./Servers";
import { PointLayer } from "./PointLayer";
import { S } from "./strings";
import { whyFailed } from "./why-failed";
import type { AnnotateTool, BrowserChromeProps } from "./types";

const TOOL_ICONS: Record<AnnotateTool, () => ReactNode> = { pointer: IconPointer, pen: IconPen, box: IconBox, text: IconText };

export function BrowserChrome({ tab, savedAddress, canOpen, focusAddress, onFocused, live, onBack, onForward, onReload, onNavigate, onGiveBack, error, paused, failed, frameRef, annotate, device, who = "none", onDetect, onServer, point, runsOn, onMore }: BrowserChromeProps) {
  const errorId = useId();
  // What the user is typing, while they are: it belongs to one tab, and the bar follows the page whenever there is
  // none. A page that loads or redirects under the user's typing does not take it away.
  // The device menu is a line of the flow under the bar, open only while it is wanted: the live view covers anything
  // drawn over the frame, so the menu never floats.
  const [open, setOpen] = useState(false);
  const deviceButton = useRef<HTMLButtonElement>(null);
  /** Closes the menu and hands the keyboard back to the button that opened it. */
  const closeMenu = () => {
    setOpen(false);
    deviceButton.current?.focus();
  };
  const [draft, setDraft] = useState<{ tab: string; text: string } | null>(null);
  const typed = draft !== null && draft.tab === (tab?.id ?? "") ? draft.text : undefined;
  const address = typed ?? tab?.url ?? savedAddress ?? "";
  useEffect(() => setDraft(null), [tab?.id, savedAddress]);
  const addressInput = useRef<HTMLInputElement>(null);
  // A tab with no page and none loading (or a page-less tab a host opened): the address line says where to type, and the words under the frame say no page is coming.
  const empty = tab === undefined ? canOpen === true : !tab.loading && tab.url === "";
  useEffect(() => {
    if (focusAddress !== true) return;
    addressInput.current?.focus();
    onFocused?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusAddress]);

  const submit = async (text: string) => {
    if ((!tab && canOpen !== true) || !onNavigate || text.trim().length === 0) return;
    // A failed address stays in the bar so a typo can be fixed; an opened one hands the bar back to the page.
    const result = await onNavigate(text.trim());
    if (result !== false) setDraft(null);
  };

  // The frame, as it is in Fit; in a device it has the device's size, inside the bezel.
  const frameEl = (style?: { width: number; height: number }) => (
      <div ref={frameRef} className="cl-browser__frame" data-device={style ? "" : undefined} style={style} aria-label={tab ? S.view(tab.title) : S.noTab} aria-busy={tab?.loading || undefined} role="region">
        {point?.layer && <PointLayer {...point.layer} />}
        {paused && !live && (
          <button type="button" className="cl-browser__still" aria-label={S.resume} title={S.resume} onClick={paused.onResume}>
            {paused.picture !== undefined && <img className="cl-browser__still-picture" src={paused.picture} alt="" />}
          </button>
        )}
        {failed && !live && (
          <div className="cl-browser__placeholder" role="status">
            <IconPage />
            <p className="cl-browser__placeholder-title">{S.failedTitle}</p>
            <p className="cl-browser__placeholder-text">{whyFailed(failed.reason)}</p>
            <button type="button" className="cl-browser__retry" disabled={tab?.loading === true} onClick={failed.onRetry}>{tab?.loading === true ? S.tryingAgain : S.tryAgain}</button>
          </div>
        )}
        {savedAddress && !tab && !live && (
          <div className="cl-browser__placeholder">
            <IconPage />
            <button type="button" className="cl-browser__retry" onClick={() => void submit(address)}>{S.resume}</button>
          </div>
        )}
        {!savedAddress && !paused && !failed && !live && (
          <div className="cl-browser__placeholder">
            <IconPage />
            <p className="cl-browser__placeholder-title">{empty ? S.emptyTabTitle(who) : tab ? S.placeholderTitle : S.noTab}</p>
            {(tab || empty) && <p className="cl-browser__placeholder-text">{empty ? S.emptyTabText(who) : S.placeholderText}</p>}
            {empty && onDetect && <Servers look={onDetect} onOpen={(s) => { if (onServer) onServer(s); else { setDraft({ tab: tab?.id ?? "", text: s.url }); void submit(s.url); } }} />}
          </div>
        )}
      </div>
  );
  const shaped = device !== undefined && device.choice.kind !== "fit" ? device : undefined;

  return (
    <div className="cl-browser">
      <div className="cl-browser__top">
        <div className="cl-browser__bar">
          <button type="button" className="cl-browser__button" aria-label={S.back} title={S.back} disabled={!onBack} onClick={onBack}>
            <IconBack />
          </button>
          <button type="button" className="cl-browser__button" aria-label={S.forward} title={S.forward} disabled={!onForward} onClick={onForward}>
            <IconForward />
          </button>
          <button type="button" className="cl-browser__button" aria-label={S.reload} title={S.reload} disabled={!onReload} onClick={onReload}>
            <IconReload />
          </button>
          <input
            ref={addressInput}
            className="cl-browser__address"
            type="text"
            inputMode="url"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            aria-label={S.address}
            placeholder={empty ? S.addressHint : undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            value={address}
            disabled={!tab && canOpen !== true}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => (tab || canOpen === true) && setDraft({ tab: tab?.id ?? "", text: e.target.value })}
            onKeyDown={(e) => {
              // A Japanese or Chinese word still being converted keeps Return and Escape for itself.
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter") {
                e.preventDefault();
                void submit(address);
              } else if (e.key === "Escape") {
                setDraft(null);
              }
            }}
          />
          {device && tab && device.choice.kind !== "fit" && device.size && (
            <span className="cl-browser__device-size" title={S.device.sizeHint} role="status">
              {S.device.size(device.size.width, device.size.height)}
            </span>
          )}
          {tab?.held && onGiveBack && (
            <button type="button" className="cl-browser__give-back" title={S.giveBackHint} onClick={onGiveBack}>
              {S.giveBack}
            </button>
          )}
          {point && (
            <button type="button" className="cl-browser__button" aria-label={point.layer ? S.point.stop : S.point.label} title={point.layer ? S.point.stop : S.point.label} aria-pressed={point.layer !== undefined}
              disabled={!point.layer && !point.onStart} onClick={point.layer ? point.onStop : point.onStart}>
              <IconPointer />
            </button>
          )}
          <button ref={deviceButton} type="button" className="cl-browser__button" aria-label={S.device.label} title={S.device.label} aria-expanded={open} disabled={!device || !tab} onClick={() => setOpen((o) => !o)}>
            <IconDevice />
          </button>
          <button type="button" className="cl-browser__button" aria-label={S.more} title={S.more} aria-haspopup="menu" disabled={!onMore}
            onClick={(e) => { const at = e.currentTarget.getBoundingClientRect(); onMore?.({ x: at.left, y: at.bottom + 4 }); }}>
            <IconMore />
          </button>
        </div>
        {device && tab && open && (
          <div className="cl-browser__device" role="group" aria-label={S.device.label} onKeyDown={(e) => e.key === "Escape" && closeMenu()}>
            {KINDS.map((kind) => (
              <button
                key={kind}
                type="button"
                className="cl-browser__device-kind"
                aria-pressed={device.choice.kind === kind}
                onClick={() => {
                  device.onKind(kind);
                  closeMenu();
                }}
              >
                <MossIcon name={kind} size={16} className="cl-browser-icon" />{S.device[kind]}
              </button>
            ))}
            <button type="button" className="cl-browser__button" aria-label={S.device.rotate} title={S.device.rotate} disabled={device.choice.kind === "fit"} aria-pressed={device.choice.kind !== "fit" ? device.choice.rotated : undefined} onClick={device.onRotate}>
              <IconRotate />
            </button>
          </div>
        )}
        {error && (
          <p className="cl-browser__error" id={errorId} role="alert">
            <IconAlert />
            <span className="cl-browser__error-text">{error}</span>
          </p>
        )}
        {runsOn !== undefined && tab && (
          <p className="cl-browser__paused" role="status">
            <IconScreen />
            <span className="cl-browser__paused-text">{tab.held ? S.runsOnHeld(runsOn) : S.runsOn(runsOn)}</span>
          </p>
        )}
        {paused && !live && (
          <p className="cl-browser__paused" role="status">
            <IconPause />
            <span className="cl-browser__paused-text">{S.paused}</span>
          </p>
        )}
      </div>
      {shaped ? (
        <div ref={shaped.stageRef} className="cl-browser__stage">
          <div className="cl-browser__bezel" data-device={shaped.choice.kind} style={{ padding: BEZEL }}>
            {frameEl(shaped.size ?? { width: 0, height: 0 })}
          </div>
        </div>
      ) : (
        frameEl()
      )}
      {annotate && tab && (
        <div className="cl-browser__annotate" role="toolbar" aria-label={S.annotate}>
          {(["pointer", "pen", "box", "text"] as const).map((tool) => {
            const Icon = TOOL_ICONS[tool];
            return (
              <button
                key={tool}
                type="button"
                className="cl-browser__tool"
                aria-pressed={annotate.tool === tool}
                aria-label={S.tools[tool]}
                title={S.tools[tool]}
                onClick={() => annotate.onTool(annotate.tool === tool ? null : tool)}
              >
                <Icon />
              </button>
            );
          })}
          <span className="cl-browser__tool-gap" />
          <button type="button" className="cl-browser__tool" aria-label={S.stopAnnotating} title={S.stopAnnotating} onClick={() => annotate.onTool(null)}>
            <IconStop />
          </button>
        </div>
      )}
    </div>
  );
}
