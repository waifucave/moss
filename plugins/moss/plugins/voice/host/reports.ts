import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";

/** Nothing from the recording, reply, provider error or key goes into either store. */
export function charge(api: HostPluginApi, to: { bot?: string; session?: string }, cost: unknown, id: string = crypto.randomUUID()): void {
  try {
    const costUsd = typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
    void api.recordCost?.({
      id, label: "Voice", ...(to.session ? { session: to.session } : to.bot ? { bot: to.bot } : {}),
      ...(costUsd === undefined ? {} : { costUsd }),
    }).catch(() => undefined);
  } catch { /* An older engine can still speak. */ }
}

/** Plain reasons only. A provider can include private details in its error. */
export function problem(api: HostPluginApi, session: string, reason?: string): void {
  try {
    const key = "speech." + session;
    if (reason === undefined) { void api.bell?.({ key }).catch(() => undefined); return; }
    const ja = Intl.DateTimeFormat().resolvedOptions().locale.startsWith("ja");
    const why = /key|sign.in|unauthori|401|403/i.test(reason)
      ? ["The voice service needs a working key or sign-in.", "音声サービスのキーまたはログインを確認してください。"]
      : /busy|limit|quota|429|credit/i.test(reason)
      ? ["The voice service is busy or has reached its limit.", "音声サービスが混み合っているか、利用上限に達しました。"]
      : /install|turned off|only listens|doesn't speak/i.test(reason)
      ? ["The selected voice is unavailable.", "選んだ音声は使えません。"]
      : /no component|player|audio device/i.test(reason)
      ? ["The audio player isn't available.", "音声プレーヤーが使えません。"]
      : /timeout|timed out|connect|offline|network/i.test(reason)
      ? ["The voice service didn't respond.", "音声サービスから応答がありません。"]
      : ["The voice service couldn't produce the audio.", "音声サービスで音声を作成できませんでした。"];
    const text = ja ? `返信を読み上げられませんでした。${why[1]}「設定」の「音声」を確認してください。`
      : `This reply couldn't be spoken. ${why[0]} Check Voice in Settings.`;
    void api.bell?.({ key, text }).catch(() => undefined);
  } catch { /* Older engines still have the note by the microphone. */ }
}
