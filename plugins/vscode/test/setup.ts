// First: a throwaway home for every test, and the real home's app folders guarded (packages/core/test/throwaway-home.ts).
import "../../../packages/core/test/throwaway-home";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

// The panel's frame points at a server that isn't there in a test: the document is told not to load it, and that is no news.
const error = console.error.bind(console);
console.error = (...args: unknown[]) => {
  if (String(args[0]).includes("Iframe page loading is disabled")) return;
  error(...args);
};
GlobalRegistrator.register();
