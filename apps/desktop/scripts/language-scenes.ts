// The same open session, account menu and Appearance page in each shipped
// language. Use the actual chooser, then wait for a translated control.
export async function languageScenes(o: {
  press(what: string, selector: string, text?: string): Promise<void>;
  ready(selector: string, text?: string): Promise<unknown>;
  shoot(name: string, ready?: () => Promise<unknown>, schemes?: readonly ("light" | "dark")[]): Promise<void>;
  escape(): Promise<void>;
  point(selector: string | undefined): Promise<void>;
  page<T>(js: string): Promise<T>;
  narrow(): Promise<void>;
  restore(): Promise<void>;
}): Promise<void> {
  const account = () => o.press("account menu", ".cl-sidebar__account");
  await account();
  for (const [lang, settings, change, session] of [
    ["en-US", "Settings", "Change", "New session"],
    ["en", "Settings", "Change", "New session"],
    ["ja", "設定", "変更", "新しいセッション"],
  ] as const) {
    await o.press("language menu", "[data-menu-item=language]");
    await o.press("language choice", `.cl-languages__option[lang="${lang}"]`);
    await o.ready(`html[lang="${lang}"] .cl-settings__button`, change);
    await o.point(undefined);
    await o.shoot(`${lang}-appearance`, undefined, ["light"]);
    try {
      await o.narrow();
      const clipped = await o.page<string[]>(`[...document.querySelectorAll('.cl-settings__button, .cl-settings__section')].filter(e => e.clientWidth && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent)`);
      console.log("Language layout", lang, "controls wider than their boxes", JSON.stringify(clipped));
    } finally { await o.restore(); }
    await o.press("close settings", ".cl-settings__close");
    await o.ready(".cl-sidebar__action", session);
    await o.shoot(`${lang}-session`, undefined, ["light"]);
    // Keep this menu open. Its Language item starts the next pass.
    await o.shoot(`${lang}-menu`, async () => {
      await account();
      await o.ready("[data-menu-item=settings]", settings);
    }, ["light"]);
  }
  await o.escape();
}
