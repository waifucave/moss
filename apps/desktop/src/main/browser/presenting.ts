// The device preview's DevTools calls (the core's `PANEL_CDP_METHODS`, `packages/core/src/browser/policy.ts`): how a
// live view shows a page as a phone or a tablet would, with touch input, the mouse as touch and a mobile user agent.
// They change how the page is presented and nothing it holds. The mouse as touch is the viewport's own work
// (`viewport.ts`): with it on, the person's left press, moves and release go to the page as touch events. A part sends them with no press on the tab it shows
// (`ui/browser-calls.ts`), the Browser tool never can, and the tab undoes them when it leaves the view they were set in
// (`tab.ts`), so a bot's next use of the tab sees a desktop's page.

/** Each device-preview method, and the call that undoes it (an empty user agent is the browser's own again). */
export const PRESENTING_RESETS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = Object.freeze({
  "Emulation.setTouchEmulationEnabled": Object.freeze({ enabled: false }),
  "Emulation.setEmitTouchEventsForMouse": Object.freeze({ enabled: false }),
  "Emulation.setUserAgentOverride": Object.freeze({ userAgent: "" }),
});

/** The device preview's methods. */
export const PRESENTING_CDP_METHODS: ReadonlySet<string> = new Set(Object.keys(PRESENTING_RESETS));
