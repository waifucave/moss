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
    if (lang === "ja") {
      for (const label of ["使用量", "アバター", "音声", "他のアプリ", "開発エージェント"]) await o.ready(".cl-settings__section", label);
      for (const label of ["シンプル", "テーマに合わせる", "暖色", "寒色", "鮮やか", "色なし"]) await o.ready(".cl-settings", label);
    }
    await o.shoot(`${lang}-appearance`);
    try {
      await o.narrow();
      const clipped = await o.page<string[]>(`[...document.querySelectorAll('.cl-settings__button, .cl-settings__section')].filter(e => e.clientWidth && e.scrollWidth > e.clientWidth + 1).map(e => e.textContent)`);
      console.log("Language layout", lang, "controls wider than their boxes", JSON.stringify(clipped));
    } finally { await o.restore(); }
    await o.press("close settings", ".cl-settings__close");
    await o.ready(".cl-sidebar__action", session);
    if (lang === "ja") {
      await o.ready(".cl-sidebar__action", "アーカイブ");
      await o.ready(".cl-conv-tools__summary", "コマンドを2件実行");
    }
    await o.shoot(`${lang}-session`);
    // Keep this menu open. Its Language item starts the next pass.
    await o.shoot(`${lang}-menu`, async () => {
      if (!await o.page<boolean>("document.querySelector('.cl-sidebar__account')?.getAttribute('aria-expanded') === 'true'")) await account();
      await o.ready("[data-menu-item=settings]", settings);
    });
  }
  await o.escape();
}
