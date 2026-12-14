// First: a throwaway home for every test, and the real home's app folders guarded (packages/core/test/throwaway-home.ts).
import "../../../packages/core/test/throwaway-home";
import { GlobalRegistrator } from "@happy-dom/global-registrator";

// The panel's frame points at nothing in a test, and the document is told not to load a page; that is no news.
const error = console.error.bind(console);
console.error = (...args: unknown[]) => {
  if (String(args[0]).includes("Iframe page loading is disabled")) return;
  error(...args);
};
// The document stands in for the window; the byte streams stay Bun's own, which the host half and the panel read and write.
const { ReadableStream, WritableStream, TransformStream } = globalThis;
GlobalRegistrator.register();
Object.assign(globalThis, { ReadableStream, WritableStream, TransformStream });
