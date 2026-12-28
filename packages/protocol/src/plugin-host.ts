// Every plugin host process and worker loads these. Importing the whole index
// also constructs the schemas for sessions, settings and the rest of the app.
export { ERR } from "./jsonrpc";
export { BUNDLED_ROOT_PLUGIN, MOSS_ERR } from "./common";
export { isKindFamily, kindCapability } from "./activity";
