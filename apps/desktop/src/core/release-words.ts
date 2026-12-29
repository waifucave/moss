// What the app says of its release (the main process's `ReleaseNotice`, release.ts), in the app's words: the line of the banner over a shell that
// is showing (root.ts `drawRelease`), and the start page's card where none is yet. Pure, so the tests and the pictures say what the window does.
export interface ReleaseNoticeView { kind: string; phase?: string; needs?: string; incoming?: string; turns?: number; agents?: number; command?: string; way?: string; from?: string; folder?: string; why?: string }
/** One of the root's calls (core-pages.ts `PAGE_CALLS`). */
export type ReleaseCall = "release.switchNow" | "release.retry" | "release.install";
type Words = (key: string, params?: Record<string, string | number>) => string;

export function releaseWords(n: ReleaseNoticeView, t: Words): { text: string; action?: { label: string; call: ReleaseCall } } {
  const p = { needs: n.needs ?? "", incoming: n.incoming ?? "", turns: n.turns ?? 0, agents: n.agents ?? 0, command: n.command ?? "", from: n.from ?? "", folder: n.folder ?? "", why: n.why ?? "" };
  if (n.kind === "cannot" && n.way === "back") {
    const text = t("release.cannot-back", p);
    return { text: n.command === undefined ? text : t("release.back-command", { text, command: n.command }), action: { label: t("release.install"), call: "release.install" } };
  }
  if (n.kind === "cannot" && (n.way === "engine" || n.way === "engine-stuck")) {
    const text = t(`release.cannot-${n.way}`, p);
    return { text: n.command === undefined ? text : t("release.engine-command", { text, command: n.command }) };
  }
  if (n.kind === "cannot" && n.way !== undefined) return { text: t(`release.cannot-${n.way}`, p) };
  if (n.kind === "cannot" && n.command !== undefined) return { text: t("release.cannot-reset", p) };
  if (n.kind === "updating") return { text: t(`release.${n.phase ?? "checking"}`, p) };
  if (n.kind === "waiting") return { text: t(p.turns + p.agents > 0 ? "release.waiting-for" : "release.waiting", p), action: { label: t("release.switch-now"), call: "release.switchNow" } };
  if (n.kind === "engine-down") return { text: t("release.engine-down", p), action: { label: t("release.retry"), call: "release.retry" } };
  return { text: t(`release.${n.kind}`, p) };
}

/** The card's title, and whether it offers another environment and the settings: where the person is asked to do something, not while it works. */
export function releaseTitle(n: ReleaseNoticeView, t: Words): { title: string; others: boolean } {
  const works = n.kind === "updating" || n.kind === "switching" || n.kind === "waiting";
  const title = n.kind === "updating" ? "updating" : n.kind === "waiting" ? "newer" : n.kind === "switching" ? "switched" : n.kind === "engine-down" ? "down" : n.way === "engine" || n.way === "engine-stuck" ? "engine" : "needed";
  return { title: t(`release.title-${title}`), others: !works };
}
