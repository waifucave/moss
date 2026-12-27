// pictures-code, full_window_scenes=attached-pointer. Exercise the live
// settings list in both appearances using the runner's throwaway engine.
export async function attachedPointerScene({ key, press, shoot, doc, until, read }: {
  key(name: string, code: number, modifiers?: number): Promise<void>;
  press(what: string, selector: string, text?: string): Promise<void>;
  shoot(name: string, ready: () => Promise<unknown>): Promise<void>;
  doc(selector: string): Promise<unknown>;
  until<T>(what: string, ms: number, probe: () => Promise<T | undefined>): Promise<T>;
  read(): Promise<{ id: string; value?: unknown }[]>;
}) {
  const pointer = "computer.attachedPointer";
  const small = "computer.smallWindow";
  const selector = (id: string) => `[data-item="${id}"] [role=switch]`;
  async function ready(on: boolean) {
    if (!await doc(".cl-settings")) {
      await key(",", 188, 4);
      if (!await doc(".cl-settings")) {
        await press("the person's row", ".cl-sidebar__account");
        await press("Settings", "[data-menu-item=settings]");
      }
    }
    if (!await doc(selector(pointer))) await press("OpenSky", "button.cl-settings__section", "OpenSky");
    await until("both screen preferences", 15_000, async () => {
      const current = await read();
      const saved = current.find((e) => e.id === pointer)?.value;
      const unchanged = current.find((e) => e.id === small)?.value;
      return saved === on && unchanged === true && await doc(selector(pointer) + `[aria-checked="${on}"]`) &&
        await doc(selector(small) + '[aria-checked="true"]') ? true : undefined;
    });
  }
  await shoot("attached-pointer-on", () => ready(true));
  await press("hide the attached pointer", selector(pointer));
  await shoot("attached-pointer-off", () => ready(false));
  await press("restore the pointer", selector(pointer));
  await ready(true);
}
