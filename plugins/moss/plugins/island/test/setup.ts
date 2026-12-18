import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/", width: 1280, height: 800 });
const noopCtx = new Proxy({}, { get: () => () => undefined });
(HTMLCanvasElement.prototype as unknown as { getContext: () => unknown }).getContext = () => noopCtx;

const { afterEach } = await import("bun:test");
const { cleanup } = await import("@testing-library/react");
afterEach(() => cleanup());
