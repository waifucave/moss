// Mochi Maker in MOSS Code, drawn and driven (the plugin at plugins/mochi-maker): a coding session's tab shows the plugin's
// panel; the panel boots the editor from the build that comes with MOSS (the pinned release, which the CI job stages into
// plugins/mochi-maker/editors/); then ONE bot tool call changes the open model and a second reads it back.
//
//  1. A coding session on MOSS's own agent is started (as code-tools-step does) and its tab shown.
//  2. The panel's own button in that tab is pressed: the plugin's layer draws a frame, and the editor boots in it
//     (`window.mochi` exists in the frame). The frame's own file layer is the plugin's (`window.mochiDesktop`).
//  3. A new model is made in the editor (what its Home dialog's "New model" does), as the person would.
//  4. The session's turn calls `mochi_run` with one `param.create`; the tool reaches the panel for THIS session and the
//     editor's history shows it, authored as the agent.
//  5. A second call, `mochi_query` on the new parameter, answers with it: read back through the tool, not the editor.
//  6. The panel's tab close mark is pressed, as the person closes it: the model holds unsaved work, so the shell asks
//     "Close Mochi Maker? It has changes that aren't saved." first; "Close anyway" closes it and the panel's frames go.
//     (It also leaves the window clear: while a panel holds unsaved work the shell asks before ANY tab change.)
//
// It passes only with the editor's build staged (the host half reads its `index.html` beside its own code, the panel loads its files
// from the plugin's own folder).
import { callTurn, clickTree, closeOwnPanel, fail, layerDocs, openOwnPanel, toSessionTab, treeDocs, until, type ExampleCtx } from "./example-steps";

export const MOCHI_MAKER_STEP = "the Mochi Maker panel is drawn in a coding session's tab and boots the editor from the build that comes with MOSS; one bot tool call (mochi_run) adds a parameter to the open model and a second (mochi_query) reads it back";

const PLUGIN = "mochi-maker";
const PARAMETER = "ParamAcceptanceSmoke";
const ASK = "ACCEPTANCE-MOCHI: say hello.";

/** The editor's frame in the panel's layer document, as an expression: its window. */
const EDITOR = "(document.querySelector('iframe') && document.querySelector('iframe').contentWindow)";

export async function mochiMakerStep(ctx: ExampleCtx): Promise<string> {
  const { cdp, rpc } = ctx;
  const done: string[] = [];
  const computer = (await rpc.request<{ computers: { name: string }[] }>("computer.list", {})).computers[0]?.name;
  if (computer === undefined) fail("computer.list lists no computer");
  const model = (await rpc.request<{ bots: { id: string; model?: string }[] }>("bot.list", {})).bots.find((b) => b.id === "alpha")?.model;
  if (model === undefined) fail("Alpha has no model to give the user's coding session");
  const folder = "mochi-maker";
  const { mkdirSync } = await import("node:fs");
  const { join } = await import("node:path");
  mkdirSync(join(ctx.userHome, folder), { recursive: true });

  // 1. The session, and its tab.
  const from0 = ctx.requests().length;
  const session = (await rpc.request<{ session: string }>("agent.start", { backend: "moss-code", computer, root: `home/${computer}/${folder}`, model, prompt: ASK }, 30_000)).session;
  await until("the first turn's end", 120_000, async () => ctx.requests().slice(from0).find((r) => r.lastUserText.includes("ACCEPTANCE-MOCHI") && r.toolUse === undefined && r.tools.length > 0));
  await toSessionTab(ctx, session);
  done.push("a coding session's tab is up");

  // 2. The panel's button, then the editor in its frame.
  // The panel's button, or its place in the Other panels menu (the bar gives a button of its own to the first three added panels only).
  const pressed = await openOwnPanel(cdp, "Mochi Maker", 60_000).then(() => true);
  if (pressed !== true) fail("the panel's button was not pressed");
  const bootedLayer = () => until("the editor booted in the panel (window.mochi in its frame)", 240_000, async () => {
    for (const d of await layerDocs(cdp, PLUGIN)) {
      if ((await cdp.evaluate(d.session, `!!(${EDITOR} && ${EDITOR}.mochi && ${EDITOR}.mochiDesktop)`).catch(() => false)) === true) return d.session;
    }
    return undefined;
  }, async () => {
    const docs = await layerDocs(cdp, PLUGIN);
    const says = await Promise.all(docs.map((d) => cdp.evaluate(d.session, "(document.querySelector('[role=status]') || document.body).innerText.slice(0, 200)").catch(() => "unreadable")));
    return `the plugin's layer documents: ${docs.length}; the panel says: ${says.map(String).join(" | ") || "nothing"}`;
  });
  const layer = await bootedLayer();
  done.push("the panel drew the editor, which booted from the build that comes with MOSS with the plugin's file layer on its window");

  // 3. A new model, as the Home dialog's "New model" makes one.
  await cdp.evaluate(layer, `${EDITOR}.mochiEditor.editor.newProject({ width: 512, height: 512 })`);
  await cdp.evaluate(layer, `${EDITOR}.mochi.settled()`);
  const before = Number(await cdp.evaluate(layer, `${EDITOR}.mochi.history().length`));

  // 4. One bot call that changes the model.
  const run = await callTurn(ctx, session, "mochi_run", { label: "acceptance: add a parameter", commands: [{ name: "param.create", args: { exportId: PARAMETER, min: 0, max: 1, default: 0, keys: [0, 1] } }] });
  if (run.result.isError) fail(`${run.called} failed: ${run.result.text.slice(0, 300)}`);
  const after = Number(await cdp.evaluate(layer, `${EDITOR}.mochi.history().length`));
  if (!(after > before)) fail(`the editor's history did not grow after ${run.called} (${before} to ${after}): ${run.result.text.slice(0, 200)}`);
  const author = String(await cdp.evaluate(layer, `JSON.stringify(${EDITOR}.mochi.history().slice(-1)[0])`));
  if (!/agent:moss/.test(author)) fail(`the editor's last history entry isn't the agent's (${author.slice(0, 200)})`);
  done.push(`${run.called} added ${PARAMETER}: the editor's history grew ${before} to ${after}, its last entry authored by the agent`);

  // 5. A second call reads it back.
  const read = await callTurn(ctx, session, "mochi_query", { ref: `@param:${PARAMETER}` });
  if (read.result.isError || !read.result.text.includes(PARAMETER)) fail(`${read.called} did not read ${PARAMETER} back: ${read.result.text.slice(0, 300)}`);
  done.push(`${read.called} read it back (${read.result.text.replace(/\s+/g, " ").slice(0, 80)}…)`);

  // The model by its name with no folder yet; a look needs no card and leaves the pose; an export is refused until the project has a folder.
  const pose = async () => String(await cdp.evaluate(layer, `JSON.stringify(${EDITOR}.mochi.pose())`));
  const posed = await pose();
  const status = await callTurn(ctx, session, "mochi_status", {});
  if (status.result.isError || !/"name": "[^"]+"/.test(status.result.text) || !/"folder": null/.test(status.result.text)) fail(`${status.called} didn't name the model and say it has no folder: ${status.result.text.slice(0, 300)}`);
  const look = await callTurn(ctx, session, "mochi_render", { pose: { [PARAMETER]: 1 }, maxSide: 256 });
  // A side panel too narrow for the editor's view gives no picture, and the tool says that.
  const narrow = /The editor's view is \d+ x \d+ pixels, too small/.exec(look.result.text)?.[0];
  if ((look.result.isError && narrow === undefined) || look.cards.length > 0) fail(`${look.called} raised ${look.cards.length} cards and answered ${look.result.text.slice(0, 300)}`);
  if ((await pose()) !== posed) fail(`${look.called} left the pose at ${await pose()}, it was ${posed}`);
  const out = await callTurn(ctx, session, "mochi_export", {});
  if (!out.result.isError || !/Save the project to a folder first/.test(out.result.text)) fail(`${out.called} of a model with no folder answered ${out.result.text.slice(0, 300)}`);
  done.push(`${status.called} named the model and said it has no folder; ${look.called} ${narrow === undefined ? "drew it posed" : `said why it has no picture ("${narrow}")`} with no card and left the pose as it was; ${out.called} was refused until it has a folder`);

  await ctx.pictureOpenEditor?.("mochi");

  // 6. Closing the panel with unsaved work asks first; Close anyway closes it.
  const question = "Close Mochi Maker? It has changes that aren't saved.";
  const asked = async (): Promise<string | undefined> => {
    for (const d of await treeDocs(cdp)) {
      const said = String(await cdp.evaluate(d.session, "(document.querySelector('[data-close-confirm] .cl-confirm__text') || {}).textContent || ''").catch(() => ""));
      if (said !== "") return said;
    }
    return undefined;
  };
  // The panel is a tab of the side panel's row, in front: the person closes it with the tab's close mark.
  await clickTree(cdp, "the Mochi Maker tab's close mark", 'button.cl-panel-tabs__close[aria-label="Close Mochi Maker"]');
  const said = await until("the shell's question before the panel with unsaved work closes", 20_000, async () => (await asked()),
    async () => `the panel's frames: ${(await layerDocs(cdp, PLUGIN)).length}`);
  if (said !== question) fail(`the question was "${said}", not "${question}"`);
  if ((await layerDocs(cdp, PLUGIN)).length === 0) fail("the panel's frames were gone before Close anyway was pressed");
  await clickTree(cdp, "Close anyway", "[data-close-confirm] button", "Close anyway");
  await until("the panel's frames gone from the window", 30_000, async () => ((await layerDocs(cdp, PLUGIN)).length === 0 ? true : undefined),
    async () => `the panel's frames: ${(await layerDocs(cdp, PLUGIN)).map((d) => d.url.split("?")[0]).join(", ")}`);
  if ((await asked()) !== undefined) fail("the question is still on screen after Close anyway");
  done.push("closing the panel with unsaved work asked \"Close Mochi Maker? It has changes that aren't saved.\" first; Close anyway closed it and its frames are gone");
  await openOwnPanel(cdp, "Mochi Maker", 60_000);
  await bootedLayer();
  await closeOwnPanel(cdp, "Mochi Maker", 30_000, "mochi-maker#mochi-maker");
  await until("the reopened editor closed cleanly", 30_000, async () => (await layerDocs(cdp, PLUGIN)).length === 0 ? true : undefined);
  done.push("the editor booted again in a new frame and closed cleanly");
  return done.join("; ");
}
