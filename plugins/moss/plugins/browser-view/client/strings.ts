// Every string the browser view shows, for the move to `moss.` keys (plan, F-M3).
export const S = {
  tabs: "Browser tabs",
  newTab: "New tab",
  close: (title: string) => `Close ${title}`,
  back: "Back",
  forward: "Forward",
  reload: "Reload",
  address: "Address",
  annotate: "Mark up the page",
  tools: { pointer: "Point at something", pen: "Draw", box: "Draw a box", text: "Write a note" } as const,
  device: {
    label: "Device",
    fit: "Fit",
    phone: "Phone",
    tablet: "Tablet",
    rotate: "Rotate",
    size: (width: number, height: number) => `${width} × ${height}`,
    sizeHint: "The page's size in CSS pixels",
  },
  stopAnnotating: "Stop marking up",
  view: (title: string) => `Page: ${title}`,
  placeholderTitle: "The live page shows here",
  placeholderText: "The page opens here as soon as the browser has it.",
  /** A tab with no page yet (not loading): where to type, and the words under the frame say so (no page is coming until one is asked for). */
  addressHint: "Type an address",
  emptyTabTitle: "No page yet",
  emptyTabText: "Type an address above to open one.",
  /** A tab the user holds in the view: the bot's commands on it wait. */
  held: "You are using this tab. The bot can see this page, and is paused from clicking and typing in it until you let go.",
  /** The explicit release of a held tab: the bot is told in its conversation and goes on. */
  giveBack: "Give back",
  giveBackHint: "Give the tab back to the bot; it is told and goes on",
  noTab: "No tab open",
  /** The live view went to another panel the person used since (R8). */
  paused: "Paused: the live page is in another panel. Click the picture to bring it here.",
  resume: "Show the live page here",
  /** What went wrong, in a sentence a person can use; the browser's own reason follows when it gave one. */
  failed: {
    tabs: "Couldn't load the tabs.",
    open: "Couldn't open a new tab.",
    close: "Couldn't close that tab.",
    navigate: "Couldn't open that address.",
    history: "Couldn't change the page.",
    reload: "Couldn't reload the page.",
    show: "Couldn't show the page here.",
    giveBack: "Couldn't give the tab back.",
    device: "Couldn't set the device preview.",
  },
  /** The browser view's plugin has no browser to drive (the plugin API has no `browser`). */
  unavailable: "The browser isn't available here.",
};
