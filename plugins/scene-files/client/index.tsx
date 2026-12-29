// The 3D files plugin's one component: `SceneFileButtons`, what fills the 3D panel's `scene.toolbar` spot. Open model and
// Save as use this plugin's file pickers (`files`, which the 3D plugin does not hold); what the person opened goes to the
// panel as a point message, and a save is made by this plugin's host half from the scene the 3D plugin hands it.
import { MossIcon, usePluginApi, windowWords } from "@waifucave/moss-plugin-sdk/ui";
import en from "../locales/en.json" with { type: "json" };
import { useEffect, useRef, useState } from "react";

export interface SceneFileButtonsProps { scope?: { session: string } | { bot: string }; formats?: readonly string[]; exports?: readonly string[] }
const TOOLBAR_SPOT = "scene.toolbar";
const t = windowWords(en.strings);
const S = {
  get open() { return t("scene-files.open"); },
  get openFilter() { return t("scene-files.openFilter"); },
  get saveAs() { return t("scene-files.saveAs"); },
  saveAsFormat: (format: string) => t("scene-files.saveAsFormat", { format }),
  saved: (name: string) => t("scene-files.saved", { name }),
  get saveFailed() { return t("scene-files.saveFailed"); },
};
interface Grant { token: string; name: string; kind?: string }
const isGrant = (g: unknown): g is Grant => typeof g === "object" && g !== null && typeof (g as Grant).token === "string" && typeof (g as Grant).name === "string";

/** One button per export format, not a menu: the save dialog is asked for from the person's own press on a button (a pick in a native
 *  menu is not a press in this page, and a gated call must leave from one). No hooks: its press is `onSave(format)`, the format as listed. */
export function SaveAsButtons({ exports, onSave }: { exports: readonly string[]; onSave: (format: string) => void }) {
  return (
    <span role="group" aria-label={S.saveAs} className="moss-scene-files__saves">
      <span className="moss-scene-files__label" aria-hidden="true"><MossIcon name="save-as" size={16} />{S.saveAs}</span>
      {exports.map((ext) => {
        const label = S.saveAsFormat(ext.toUpperCase());
        return <button key={ext} type="button" className="moss-scene-files__control"
          aria-label={label} title={label} onClick={() => onSave(ext)}>{ext.toUpperCase()}</button>;
      })}
    </span>
  );
}

export function SceneFileButtons({ props }: { props?: SceneFileButtonsProps }) {
  const api = usePluginApi();
  const [message, setMessage] = useState<string | null>(null);
  const scope = props?.scope;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;

  const tell = (models: Grant[], refused?: string) => {
    const s = scopeRef.current;
    if (s === undefined) return;
    void api.points.send(TOOLBAR_SPOT, { scope: s, models: models.filter((g) => g.kind === undefined || g.kind === "file").map((g) => ({ token: g.token, name: g.name })), ...(refused === undefined || refused === "" ? {} : { refused }) }).catch(() => setMessage(S.saveFailed));
  };

  useEffect(() => {
    const off = api.files?.onDrop?.((grants, refused) => tell((grants as unknown[]).filter(isGrant), refused));
    return () => off?.();
  }, [api]);

  async function openModel(): Promise<void> {
    const pick = api.files?.pickOpen;
    if (pick === undefined) return;
    const r = await pick({ filters: [{ name: S.openFilter, extensions: [...(props?.formats ?? [])] }] });
    if ("grants" in r) tell((r.grants as unknown[]).filter(isGrant));
  }

  async function saveAs(ext: string): Promise<void> {
    const s = scopeRef.current;
    const pickSave = api.files?.pickSave;
    if (pickSave === undefined || s === undefined) return;
    // The picker opens only just after the press: on a busy computer it can be refused, and that is said.
    const r = await pickSave({ suggestedName: `scene.${ext}`, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] }).catch(() => undefined);
    if (r === undefined) return setMessage(S.saveFailed);
    if (!("grants" in r) || r.grants[0] === undefined) return;
    const grant = r.grants[0];
    try {
      const out = await api.host.call<{ ok: true } | { ok: false; error: string }>("save", { scope: s, token: grant.token, format: ext });
      setMessage(out.ok ? S.saved(grant.name) : out.error);
    } catch (e) {
      setMessage(e instanceof Error && e.message !== "" ? e.message : S.saveFailed);
    }
  }

  return (
    <span className="moss-scene-files" onDragOver={(e) => e.preventDefault()}>
      <button type="button" className="moss-scene-files__control" aria-label={S.open} title={S.open} onClick={() => void openModel()}>
        <MossIcon name="mesh-open" size={18} />
      </button>
      <SaveAsButtons exports={props?.exports ?? []} onSave={(ext) => void saveAs(ext)} />
      {message !== null ? <span className="moss-scene-files__note" role="status">{message}</span> : null}
    </span>
  );
}
