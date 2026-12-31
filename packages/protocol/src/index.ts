// The inherited protocol: JSON-RPC 2.0 over NDJSON, `SessionEvent` and its methods. C1 retires it method by method.
export * from "./jsonrpc";
export * from "./events";
export * from "./methods";
export * from "./ndjson";
export * from "./conn-writer";
export * from "./cowork";

// MOSS's protocol (spec revision 17): the shared vocabulary, the roles, one file per area, and the index that
// gathers them. Names here never repeat one of the inherited exports above.
export * from "./common";
export * from "./strings";
export * from "./visible-text";
export * from "./shell-line";
export * from "./card-children";
export * from "./card-readable";
export * from "./roles";
export * from "./rpc";
export * from "./chat-reach";
export * from "./plugins";
export * from "./approvals";
export * from "./library";
export * from "./phone-files";
export * from "./sessions";
export * from "./ping";
export * from "./devices";
export * from "./card-starter";
export * from "./pair-words-card";
export * from "./access-card";
export * from "./computers";
export * from "./settings-list";
export * from "./coding-texts";
export * from "./take-over";
export * from "./talks";
export * from "./messages";
export * from "./code-look";
export * from "./mount";
export * from "./agents";
export * from "./projects";
export * from "./code-routines";
export * from "./app";
export * from "./page-question";
export * from "./browser";
export * from "./screen";
export * from "./usage";
export * from "./own-day";
export * from "./moss";
// The split into two apps on one engine (spec revision 19): surfaces and the router, the host, one release, what the
// engine gives every place, and bots as engine data.
export * from "./surfaces";
export * from "./push-routing";
export * from "./host";
export * from "./release";
export * from "./activity";
export * from "./bots";
// The session canvas (spec revision 20, §9.5): the session graph, who may reach whom, and a scene to play.
export * from "./session-graph";
export * from "./reach";
export * from "./session-scene";
export * from "./card-order";
// Where the thing a call is about lives: the one door between the person's environments.
export * from "./lives";
export * from "./abilities";
