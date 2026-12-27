import { kitText } from "./kit-text";
// A coding project as MOSS Code's parts draw it: its mark (the icon the person chose, or the one its id gives, in the project's colour),
// how it stands in a few words, and the live list of them (`projects.list`).
import type { ProjectColour, ProjectMissed, ProjectOpened, ProjectState, ProjectSuggestion, ProjectToldAll, ProjectView } from "@waifucave/moss-protocol";
import type { CSSProperties } from "react";
import { useLiveList } from "./live-list";
import drawn from "./session-icons/session-icons.json";

export type { ProjectColour, ProjectMissed, ProjectOpened, ProjectState, ProjectSuggestion, ProjectToldAll, ProjectView };

/** Each colour's word, and the colour itself: one that reads on the light ground and one on the dark. */
export const PROJECT_COLOUR_WORDS: Readonly<Record<ProjectColour, { word: string; paint: string }>> = {
  grey: { get word() { return kitText("moss.kit.colour.grey"); }, paint: "light-dark(#666666, #ABABAB)" },
  red: { get word() { return kitText("moss.kit.colour.red"); }, paint: "light-dark(#C23A31, #F0786F)" },
  orange: { get word() { return kitText("moss.kit.colour.orange"); }, paint: "light-dark(#B65B06, #F09C50)" },
  yellow: { get word() { return kitText("moss.kit.colour.yellow"); }, paint: "light-dark(#8B6A04, #E2BD45)" },
  green: { get word() { return kitText("moss.kit.colour.green"); }, paint: "light-dark(#2F7D3D, #6EC57C)" },
  teal: { get word() { return kitText("moss.kit.colour.teal"); }, paint: "light-dark(#0F7B74, #52C2B8)" },
  purple: { get word() { return kitText("moss.kit.colour.purple"); }, paint: "light-dark(#7D49C0, #B793EF)" },
  pink: { get word() { return kitText("moss.kit.colour.pink"); }, paint: "light-dark(#B6387C, #EE84B9)" },
  brown: { get word() { return kitText("moss.kit.colour.brown"); }, paint: "light-dark(#855A3B, #CFA483)" },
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
  if (p.finishedAt !== undefined) return kitText("moss.kit.project.finished");
  if (p.offline) return kitText("moss.kit.project.off", { name: p.computer });
  const s = p.state;
  if (s === undefined) return "";
  return [
    s.needsYou > 0 ? kitText("moss.kit.project.needsYou") : "", s.working > 0 ? kitText("moss.kit.project.working", { count: s.working }) : "",
    s.needsYou === 0 && s.working === 0 ? (s.sessions === 0 ? kitText("moss.kit.project.none") : kitText("moss.kit.project.sessions", { count: s.sessions })) : "",
  ].filter((w) => w !== "").join(" · ");
}

/** The person's projects, live; undefined until the first answer, and an empty list where MOSS doesn't know projects. */
export function useProjects(): readonly ProjectView[] | undefined {
  return useLiveList<ProjectView>("projects.list", "projects", "projects_changed");
}
