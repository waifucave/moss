// A page that loads code from its own pinned download, for the app's tests: `downloads.import` gives it a module of the
// download in its own realm (a web build's glue, whose own relative import resolves under the download's base), and runs
// another as a module script in a child frame of its own (a web build that boots in a document of its own). What came of
// each is written into the page's text.
import { jsx } from "react/jsx-runtime";
import { useEffect, useState } from "react";
import { usePluginApi, useSurface } from "@waifucave/moss-plugin-sdk/ui";

const note = (text) => String(text).replace(/[\n\r]+/g, " ");

export function FixtureDownload() {
  const surface = useSurface();
  const api = usePluginApi();
  const [facts, setFacts] = useState({});
  const set = (k, v) => setFacts((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    surface({ width: 360, height: 160, regions: [{ x: 0, y: 0, width: 360, height: 160 }], visible: true });
    api.downloads.import("tool", "glue.js")
      .then((glue) => set("realm", `answer=${glue.answer(20)}`))
      .catch((err) => set("realm", `refused: ${note(err.message ?? err)}`));
    const frame = document.createElement("iframe");
    frame.style.display = "none";
    document.body.appendChild(frame);
    api.downloads.import("tool", "boot.js", { frame })
      .then(() => set("frame", `booted=${frame.contentWindow.fixtureBooted}`))
      .catch((err) => set("frame", `refused: ${note(err.message ?? err)}`));
    api.downloads.import("tool", "../../other/x.js")
      .then(() => set("dots", "imported"))
      .catch((err) => set("dots", `refused: ${note(err.message ?? err)}`));
  }, []);

  const text = Object.entries(facts).map(([k, v]) => `${k}: ${v}`).join(" | ");
  return jsx("div", { "data-fixture": "download", style: { width: 360, height: 160 }, children: jsx("p", { children: `download | ${text}` }) });
}
