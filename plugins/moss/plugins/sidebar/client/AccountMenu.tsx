import { windowLanguage } from "@waifucave/moss-plugin-sdk/ui";
// The account's menu and the plan's ring at the sidebar's foot (the look reference of 2026-12-22): what is left of the plan in use, as the
// person's own coding apps say it, and the way to where it is told in full.
import { ChoiceMenu, type MenuItem } from "@waifucave/moss-plugin-sdk/choice-menu";
import type { RefObject } from "react";
import { IconChart, IconDevices, IconFeedback, IconGear, IconHelp, IconKey, IconLanguage, IconPhone } from "./icons";
import { MenuPlace } from "./SessionMenu";
import { S } from "./strings";
import type { PlanUse } from "./types";

/** The reading that says most: the fullest window still running, of the plans MOSS can read. What everybody together uses (`other:everyone, …`, for
 *  whoever runs the service) is no plan of the person's. */
export function fullest(readings: readonly PlanUse[], now: number): PlanUse | undefined {
  return readings.filter((r) => (r.resetsAt === undefined || r.resetsAt > now) && !/^other:everyone\b/i.test(r.window ?? "")).sort((a, b) => b.usedPercent - a.usedPercent)[0];
}

/** The plan's name, as the account row says it; none where its app named only itself. */
export function planName(use: PlanUse | undefined): string | undefined {
  const name = use?.plan?.trim() ?? "";
  return name === "" || name.toLowerCase() === use?.source?.toLowerCase() ? undefined : name[0]!.toUpperCase() + name.slice(1);
}

const DAY = 86_400_000;
/** `43% · resets Thu`; within a day, the hour; a week away or more, the date. */
export function planLine(use: PlanUse, now: number): string {
  const pct = `${Math.round(use.usedPercent)}%`;
  if (use.resetsAt === undefined) return pct;
  const when = new Date(use.resetsAt).toLocaleString(windowLanguage(), use.resetsAt - now < DAY ? { hour: "numeric", minute: "2-digit" } : use.resetsAt - now < 6.5 * DAY ? { weekday: "short" } : { month: "short", day: "numeric" });
  return `${pct} · ${S.resets(when)}`;
}

export function PlanRing({ use, onOpen }: { use: PlanUse; onOpen: () => void }) {
  const part = Math.min(100, Math.max(0, use.usedPercent));
  const label = S.planUse(planLine(use, Date.now()));
  return (
    <button type="button" className="cl-sidebar__icon-button cl-sidebar__plan" aria-label={label} title={label} data-full={part >= 90 || undefined} onClick={onOpen}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle className="cl-sidebar__plan-ground" cx="8" cy="8" r="6" pathLength="100" />
        <circle className="cl-sidebar__plan-part" cx="8" cy="8" r="6" pathLength="100" strokeDasharray={`${part} 100`} transform="rotate(-90 8 8)" />
      </svg>
    </button>
  );
}

export function AccountMenu({ opener, name, use, onSettings, onUsage, onLanguage, onDevices, onKeys, onHelp, onFeedback, onApps, onClose }: { onApps?: () => void; onLanguage?: () => void; onDevices?: () => void; onKeys?: () => void; onHelp?: () => void; onFeedback?: () => void; opener: RefObject<HTMLButtonElement | null>; name: string; use?: PlanUse; onSettings: () => void; onUsage?: () => void; onClose: () => void }) {
  const items: MenuItem[] = [
    { id: "settings", label: S.settings, action: true, icon: <IconGear />, shortcut: /mac/i.test(navigator.platform) ? "⌘," : "Ctrl+,", onPick: onSettings },
    ...(onUsage === undefined ? [] : [{ id: "usage", label: S.usage, action: true, icon: <IconChart />, onPick: onUsage, ...(use === undefined ? {} : { value: planLine(use, Date.now()) }) }]),
    ...(onLanguage === undefined ? [] : [{ id: "language", label: S.language, action: true, icon: <IconLanguage />, onPick: onLanguage }]),
    ...(onHelp === undefined ? [] : [{ id: "help", label: S.help, action: true, icon: <IconHelp />, onPick: onHelp }]),
    ...(onFeedback === undefined ? [] : [{ id: "feedback", label: S.feedback, action: true, icon: <IconFeedback />, onPick: onFeedback }]),
  ];
  const more: MenuItem[] = [
    ...(onApps === undefined ? [] : [{ id: "apps", label: S.getApps, action: true, icon: <IconPhone />, onPick: onApps }]),
    ...(onDevices === undefined ? [] : [{ id: "devices", label: S.devices, action: true, icon: <IconDevices />, onPick: onDevices }]),
    ...(onKeys === undefined ? [] : [{ id: "keys", label: S.keys, action: true, icon: <IconKey />, onPick: onKeys }]),
  ];
  return (
    <MenuPlace opener={opener} beside=".cl-sidebar__account" width={280} whole>
      <ChoiceMenu label={S.account(name)} side="start" sections={more.length === 0 ? [{ items }] : [{ items }, { items: more }]} opener={opener} onClose={onClose} />
    </MenuPlace>
  );
}
