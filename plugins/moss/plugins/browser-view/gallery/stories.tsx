// Every browser panel state the gallery shows. The container stories run the real panel over a stand-in browser API
// (`fake-api.ts`) that never draws a live view, so the frame shows its placeholder: the dashed box is where the
// browser's live view goes.
import { runtimeWith, TestLayer } from "@waifucave/moss-plugin-sdk/ui/testing";
import { useEffect, useState } from "react";
import { BrowserChrome } from "../client/BrowserChrome";
import { BrowserPanel } from "../client/BrowserPanel";
import { FIT, deviceViewport, type DeviceChoice, type DeviceKind } from "../client/device";
import type { AnnotateTool, TabView } from "../client/types";
import { fakeBrowser } from "./fake-api";
import { TAB_VIEWS, TABS, tabView } from "./fixtures";
import type { Story } from "./story";

const noop = () => undefined;

/** The real panel, over a browser holding `tabs`. */
function Panel({ tabs }: { tabs: TabView[] }) {
  const [runtime] = useState(() => {
    const api = fakeBrowser(tabs, { shows: false });
    return runtimeWith({ api: () => ({ browser: api }) });
  });
  return (
    <div className="story-browser">
      <TestLayer runtime={runtime}>
        <BrowserPanel props={{ app: "browser", bot: "alpha" }} />
      </TestLayer>
    </div>
  );
}

/** The chrome alone, with the annotate strip the panel does not mount yet (the API has no way to send marks). */
function Annotating({ tool: initial = null }: { tool?: AnnotateTool | null }) {
  const [tool, setTool] = useState<AnnotateTool | null>(initial);
  return (
    <div className="story-browser cl-browser-panel">
      <BrowserChrome tab={TABS[0]} onBack={noop} onReload={noop} onNavigate={noop} annotate={{ tool, onTool: setTool }} />
    </div>
  );
}

/** The chrome in a device, in a panel of the story's own size: the stage is as big as the panel leaves it. */
function Device({ initial }: { initial: DeviceChoice }) {
  const [choice, setChoice] = useState(initial);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    if (!stage) return;
    const observer = new ResizeObserver(([e]) => e && setRoom({ width: Math.floor(e.contentRect.width), height: Math.floor(e.contentRect.height) }));
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stage]);
  return (
    <div className="story-browser cl-browser-panel">
      <BrowserChrome
        tab={TABS[0]}
        onBack={noop}
        onReload={noop}
        onNavigate={noop}
        device={{
          choice,
          onKind: (kind: DeviceKind) => setChoice((c) => ({ ...c, kind })),
          onRotate: () => setChoice((c) => ({ ...c, rotated: !c.rotated })),
          size: deviceViewport(choice, room),
          stageRef: setStage,
        }}
      />
    </div>
  );
}

export const browserStories: Story[] = [
  {
    id: "browser-view/tabs",
    title: "The browser's chrome around the live page",
    notes: "The tab row, back, forward, reload and the address bar. The dashed frame is where the browser's live view goes.",
    width: 720,
    height: 480,
    render: () => <Panel tabs={TAB_VIEWS} />,
  },
  {
    id: "browser-view/loading-held",
    title: "A page loading, and a tab the user holds",
    notes: "The first tab's globe turns while its page loads; the second shows a hand because the user holds it in the view.",
    width: 720,
    height: 360,
    render: () => (
      <Panel
        tabs={[
          tabView("b1", { title: "Docs preview", url: "http://localhost:4321/docs/", loading: true }),
          tabView("b2", { title: "Plugin index", url: "https://plugins.moss.dev/", heldByUser: true }),
        ]}
      />
    ),
  },
  {
    id: "browser-view/no-tab",
    title: "No tab open",
    notes: "A bot's browser with no page yet: the placeholder says so, and + opens one.",
    width: 720,
    height: 360,
    render: () => <Panel tabs={[]} />,
  },
  {
    id: "browser-view/refused",
    title: "An address the browser refused",
    notes: "The reason, in plain words, on a line attached to the bar. The address stays so a typo can be fixed.",
    width: 720,
    height: 360,
    render: () => (
      <div className="story-browser cl-browser-panel">
        <BrowserChrome tab={TABS[0]} onBack={noop} onReload={noop} onNavigate={noop} error="Couldn't open that address. Pages from files on this environment aren't allowed." />
      </div>
    ),
  },
  {
    id: "browser-view/did-not-load",
    title: "A page that didn't load",
    notes: "The frame says so in the look of a tab with no page, with the reason in plain words and a button that asks for the page again. The live view steps aside until the page is there.",
    width: 720,
    height: 420,
    render: () => <Panel tabs={[tabView("b1", { title: "", url: "https://docs.moss.dev/start", failed: "ERR_NAME_NOT_RESOLVED" })]} />,
  },
  {
    id: "browser-view/paused",
    title: "The live view in another panel",
    notes: "Another panel the person used since has the live view (R8). This one holds the tab's last picture, marked paused on a line above the frame; clicking the picture brings the live view back.",
    width: 720,
    height: 420,
    render: () => (
      <div className="story-browser cl-browser-panel">
        <BrowserChrome tab={TABS[0]} onBack={noop} onReload={noop} onNavigate={noop} paused={{ onResume: noop }} />
      </div>
    ),
  },
  {
    id: "browser-view/annotating",
    title: "Marking up the page",
    notes: "The box tool is on: the user draws on the page for the bot. The strip sits below the page, never over it. The panel does not mount it until the browser API can send marks.",
    width: 720,
    height: 480,
    render: () => <Annotating tool="box" />,
  },
  {
    id: "browser-view/device-fit",
    title: "The device control, on Fit",
    notes: "Fit is the default: the page fills the panel as it always did. Phone and Tablet are one press away; rotate waits for a device.",
    width: 720,
    height: 480,
    render: () => <Device initial={FIT} />,
  },
  {
    id: "browser-view/device-phone",
    title: "A phone",
    notes: "The page at 390 by 844 CSS pixels, our own drawn bezel around the frame (the live view covers the frame, so nothing is drawn inside it). Too small a panel cuts each side to what fits; the true size is read out beside the control.",
    width: 720,
    height: 560,
    render: () => <Device initial={{ kind: "phone", rotated: false }} />,
  },
  {
    id: "browser-view/device-tablet",
    title: "A tablet, rotated",
    notes: "The page at 820 by 1180, sides swapped, cut to the room the panel leaves.",
    width: 900,
    height: 640,
    render: () => <Device initial={{ kind: "tablet", rotated: true }} />,
  },
];
