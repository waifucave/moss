// When a plugin is disabled its API is already closed, including outside.run. Retain only
// the inverse of a successful Simulator boot by the bundled preview, never a plugin command.
export class PreviewLifetime {
  readonly #owned = new Map<string, { session?: string; shutdown: () => Promise<void> }>();
  constructor(private readonly notify: (session?: string) => Promise<unknown>) {}

  observed(args: readonly string[], session: string | undefined, shutdown: () => Promise<void>) {
    const [tool, action, id] = args;
    if (args.length !== 3 || tool !== "simctl" || !id || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return;
    if (action === "boot") this.#owned.set(id, { ...(session ? { session } : {}), shutdown });
    if (action === "shutdown") this.#owned.delete(id);
  }

  async ended(session: string) {
    // No other session id reaches the plugin. A panel can still be using this device.
    if ([...this.#owned.values()].some((d) => d.session === session)) await this.notify(session).catch(() => {});
  }

  async quit() {
    if (this.#owned.size) await this.notify().catch(() => {});
    await this.stop();
  }

  async stop() {
    const devices = [...this.#owned.values()];
    this.#owned.clear();
    await Promise.allSettled(devices.map((d) => d.shutdown()));
  }
}
