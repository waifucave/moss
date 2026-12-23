// A coding project as MOSS Code's parts draw it: its mark (the icon the person chose, or the one its id gives, in the project's colour),
// how it stands in a few words, and the live list of them (`projects.list`).
import type { ProjectColour, ProjectOpened, ProjectState, ProjectSuggestion, ProjectView } from "@waifucave/moss-protocol";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useCore } from "./index";
import drawn from "./session-icons/session-icons.json";

export type { ProjectColour, ProjectOpened, ProjectState, ProjectSuggestion, ProjectView };

/** Each colour's word, and the colour itself: one that reads on the light ground and one on the dark. */
export const PROJECT_COLOUR_WORDS: Readonly<Record<ProjectColour, { word: string; paint: string }>> = {
  grey: { word: "Grey", paint: "light-dark(#666666, #ABABAB)" },
  red: { word: "Red", paint: "light-dark(#C23A31, #F0786F)" },
  orange: { word: "Orange", paint: "light-dark(#B65B06, #F09C50)" },
  yellow: { word: "Yellow", paint: "light-dark(#8B6A04, #E2BD45)" },
  green: { word: "Green", paint: "light-dark(#2F7D3D, #6EC57C)" },
  teal: { word: "Teal", paint: "light-dark(#0F7B74, #52C2B8)" },
  purple: { word: "Purple", paint: "light-dark(#7D49C0, #B793EF)" },
  pink: { word: "Pink", paint: "light-dark(#B6387C, #EE84B9)" },
  brown: { word: "Brown", paint: "light-dark(#855A3B, #CFA483)" },
};

/** The icons a session or a project may have, in their file's order. */
export const SESSION_ICONS: readonly string[] = drawn.icons.map((i) => i.id);

/** The icon of one without a choice: its id's (the file's rule). */
function iconOf(id: string): string {
  let h = 2166136261;
  for (const b of new TextEncoder().encode(id)) h = Math.imul(h ^ b, 16777619) >>> 0;
  return SESSION_ICONS[h % SESSION_ICONS.length]!;
}

/** A project's icon in its colour; `tile` puts it on a soft square of that colour, `size` is the square's side then. */
export function ProjectMark({ id, icon, colour, size = 16, tile = false }: { id: string; icon?: string | undefined; colour?: ProjectColour | undefined; size?: number; tile?: boolean }) {
  const paths = (drawn.icons.find((i) => i.id === icon) ?? drawn.icons.find((i) => i.id === iconOf(id))!).paths;
  const glyph = tile ? Math.round(size * 0.56) : size;
  const paint: CSSProperties = {
    display: "inline-grid", placeItems: "center", flex: "none", width: size, height: size, color: PROJECT_COLOUR_WORDS[colour ?? "grey"]?.paint ?? PROJECT_COLOUR_WORDS.grey.paint,
    ...(tile ? { borderRadius: Math.round(size * 0.28), background: "color-mix(in srgb, currentColor 15%, transparent)" } : {}),
  };
  return (
    <span data-project-mark={colour ?? "grey"} aria-hidden="true" style={paint}>
      <svg width={glyph} height={glyph} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" focusable="false">
        {paths.map((d) => <path key={d} d={d} />)}
      </svg>
    </span>
  );
}

export const needsYouOf = (p: { state?: ProjectState | undefined }): number => p.state?.needsYou ?? 0;

/** How a project stands, in a few words; the first is what matters most. */
export function projectStateWords(p: Pick<ProjectView, "state" | "offline" | "finishedAt" | "computer">): string {
  if (p.finishedAt !== undefined) return "Finished";
  if (p.offline) return `${p.computer} is off`;
  const s = p.state;
  if (s === undefined) return "";
  const of = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [
    s.needsYou > 0 ? "Needs you" : "", s.working > 0 ? of(s.working, "working", "working") : "",
    s.needsYou === 0 && s.working === 0 ? (s.sessions === 0 ? "No sessions yet" : of(s.sessions, "session", "sessions")) : "",
  ].filter((w) => w !== "").join(" · ");
}

/** How often the projects of other environments are asked about again while someone looks. */
const LOOK_MS = 15_000;

/** The person's projects, live; undefined until the first answer, and an empty list where MOSS doesn't know projects. `looking`: a page that
 *  shows how those of other environments stand, which are asked again while it is seen. */
export function useProjects(looking = false): readonly ProjectView[] | undefined {
  const core = useCore();
  const [list, setList] = useState<readonly ProjectView[] | undefined>();
  const asking = useRef(false);
  const again = useRef(false);
  useEffect(() => {
    if (!core) return;
    let live = true;
    const read = () => {
      if (asking.current) { again.current = true; return; }
      asking.current = true;
      void (core.call("projects.list", {}) as Promise<{ projects?: ProjectView[] } | undefined>).then((r) => { if (live) setList(Array.isArray(r?.projects) ? r.projects : []); }, () => { if (live) setList((was) => was ?? []); })
        .finally(() => { asking.current = false; if (live && again.current) { again.current = false; read(); } });
    };
    read();
    const off = core.on?.("projects_changed", read);
    const t = looking ? setInterval(() => { if (document.visibilityState !== "hidden") read(); }, LOOK_MS) : undefined;
    return () => { live = false; off?.(); clearInterval(t); };
  }, [core, looking]);
  return list;
}
