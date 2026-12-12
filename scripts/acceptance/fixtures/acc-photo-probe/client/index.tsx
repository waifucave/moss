// The probe's one panel (PhotoCraft's): the person's press fetches the pinned release through the engine, and the
// acceptance step then starts a pass (`window.__photoProbe.apps.photo.run(…)`).
import { useEffect, useState } from "react";
import { usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { APPS, docRecord, Probe } from "./probe";

const stages: Record<string, HTMLElement | null> = {};

function probeFor(api: any): Probe {
  return docRecord().apps.photo ?? new Probe(APPS.photo, api, () => stages.photo ?? null);
}

export function PhotoPanel() {
  const api = usePluginApi() as any;
  const probe = probeFor(api);
  const [, tick] = useState(0);
  useEffect(() => {
    void probe.refresh().catch(() => undefined);
    const timer = setInterval(() => {
      if (probe.state === "fetching" || probe.state === "idle") void probe.refresh().catch((e: unknown) => { probe.error = String((e as Error)?.message ?? e).slice(0, 200); });
      tick((n) => n + 1);
    }, 500);
    return () => clearInterval(timer);
  }, [probe]);
  const canGet = probe.state === "absent" || probe.state === "failed";
  return (
    <div data-probe-panel="photo" data-probe-state={probe.state} style={{ position: "fixed", inset: 0, display: "flex", flexDirection: "column", font: "12px system-ui" }}>
      <div style={{ padding: 8, flex: "none" }}>
        <b>PhotoCraft probe</b> <span data-probe-status="">{probe.state}</span>{" "}
        {canGet ? <button type="button" data-probe-get="" onClick={() => void probe.get()}>Get the editor</button> : null}
        {probe.error !== undefined ? <div role="alert">{probe.error}</div> : null}
        <div data-probe-last="" style={{ opacity: 0.7, overflow: "hidden", maxHeight: 48 }}>{probe.lines.slice(-3).join(" | ")}</div>
      </div>
      <div ref={(el) => { stages.photo = el; }} style={{ position: "relative", flex: 1, minHeight: 0 }} />
    </div>
  );
}
