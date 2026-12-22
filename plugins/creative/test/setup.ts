// First: a throwaway home for every test, and the real home's app folders guarded (packages/core/test/throwaway-home.ts).
import "../../../packages/core/test/throwaway-home";
// A DOM for the component tests (happy-dom), keeping the runtime's own web streams: the channel the panel and the host
// half talk over is built on them, and happy-dom's stand-ins lack what it uses (`getWriter`, `getReader`).
import { GlobalRegistrator } from "@happy-dom/global-registrator";

const kept = { ReadableStream, WritableStream, TransformStream, TextEncoder, TextDecoder, Blob, Response, fetch };
GlobalRegistrator.register();
Object.assign(globalThis, kept);
