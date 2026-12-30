// Native UI reads the window's current table when it opens. The app can quit before a window exists.
import { translate, type StringTable } from "@waifucave/moss-plugin-sdk/ui/bridge";
import { CORE_STRINGS_EN } from "./ui/core-strings";

const english: StringTable = { lang: "en", strings: CORE_STRINGS_EN };
export function nativeText(strings = english) {
  return (key: string, vars?: Record<string, string | number>) => translate(strings, `moss.core.${key}`, vars);
}

export function automaticQuestion(strings: StringTable, q: { environment: string; self: boolean; session?: boolean; codingStart?: string }) {
  const t = nativeText(strings);
  const choice = translate(strings, `moss.kit.level_words.${q.codingStart ?? "automatic"}.label`);
  const where = q.self || q.environment === "this environment" ? t("automatic.here") : q.environment;
  return {
    message: q.codingStart ? t("automatic.start", { where, choice }) : q.session ? t("automatic.session", { choice }) : t("automatic.environment", { where, choice }),
    detail: q.codingStart ? t("automatic.start-detail") : q.session ? t("automatic.session-detail") : t("automatic.environment-detail", { where }),
    buttons: [t("dialog.cancel"), choice],
  };
}

export function pageQuestionWords(strings: StringTable, connector: string, text: string) {
  const t = nativeText(strings);
  return { message: t("page.ask-title", { connector }), detail: t("page.ask-detail", { text }), buttons: [t("dialog.cancel"), t("page.ask-once")] };
}

export function pageSaveWords(strings: StringTable, name: string, bytes: number) {
  const t = nativeText(strings);
  const label = t("page.file", { name, count: bytes, size: bytes.toLocaleString() });
  return { title: t("page.save", { label }), message: label, defaultPath: name };
}

export function joinWords(strings: StringTable, name: string) {
  const t = nativeText(strings);
  return { title: t("notice.join", { name }), body: t("notice.compare") };
}

export function needsWords(strings: StringTable | undefined, name: string, app: string) {
  const t = nativeText(strings);
  return { title: t("notice.needs", { name }), body: t("notice.answer", { app }) };
}

export function browserMenuWords(strings?: StringTable) {
  const t = nativeText(strings);
  return {
    back: t("browser.back"), forward: t("browser.forward"), reload: t("browser.reload"),
    cut: t("browser.cut"), copy: t("browser.copy"), paste: t("browser.paste"), selectAll: t("browser.select-all"),
  };
}
