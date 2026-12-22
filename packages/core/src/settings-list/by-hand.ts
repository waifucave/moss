// What a person changes in Settings that no chat can do for them, with the place where they do it: MOSS's settings search answers
// with these, so it can say it in plain words instead of failing. Everything else a person can change by hand, MOSS's own tools reach
// (packages/core/test/settings-list/chat-reach.test.ts goes through every control and fails on one that has neither).
export interface ByHand {
  title: string;
  /** Where the person does it, as they would find it. */
  where: string;
  /** Why it isn't done from a chat. */
  why: string;
}

export const BY_HAND = {
  accountSignIn: { title: "Sign in to your waifucave account", where: "Settings, Account", why: "You sign in yourself, in your browser." },
  screenPermission: { title: "Allow screen viewing and control", where: "Settings, Devices, Screen viewing", why: "Your operating system asks you itself." },
  sandboxSetup: { title: "Set up the protected area for bots on Windows", where: "Settings, Account, Bash for bots", why: "Windows asks for your permission itself." },
  pairJoin: { title: "Join with a code another device shows", where: "Settings, Devices, Pair a device", why: "The code goes only into that field, never into a chat." },
  pairCancel: { title: "Cancel a pairing code", where: "Under the code itself", why: "The code is on your screen, not in the chat." },
  manageSettings: { title: "Let another bot manage settings and use saved secrets", where: "The bot's settings, Manage settings and use saved secrets", why: "Only you decide which bot may change your settings." },
  pluginFromFile: { title: "Add a plugin from a folder or a file", where: "Plugins, Add", why: "You pick the folder or the file on your own screen." },
  devFolder: { title: "Add a folder of a plugin you are developing", where: "MOSS Code, Plugins, Add", why: "You pick the folder on your own screen." },
  avatarModel: { title: "Add or remove your own avatar model", where: "MOSS Code, Settings, Avatar", why: "You pick the model's file on your own screen." },
  phone: { title: "This phone: its hosts, switching between them, unpairing", where: "On the phone, Settings, This phone", why: "The phone keeps these itself." },
  phoneAlerts: { title: "Allow notifications on the phone", where: "On the phone, when MOSS asks, or in the phone's own settings", why: "The phone's system asks you itself." },
} as const satisfies Record<string, ByHand>;
