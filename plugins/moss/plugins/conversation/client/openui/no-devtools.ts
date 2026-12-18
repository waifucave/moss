// Imported first by every file here that imports `@openuidev/react-lang`, before it. In a development build
// (`NODE_ENV === "development"`, as the shell's gallery test builds) react-lang's web entry mounts OpenUI's inspector,
// which loads a script from a CDN into the page. It mounts that once per page and skips it when this flag is already
// set, so setting it here first keeps it out: nothing in the conversation loads code from the web. A production build
// drops that code anyway.
const AUTO_MOUNT = Symbol.for("openui.devtools.autoMount");
(globalThis as { [key: symbol]: unknown })[AUTO_MOUNT] = true;

export const DEVTOOLS_OFF = AUTO_MOUNT;
