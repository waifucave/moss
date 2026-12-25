// Whether a tool loaded in a conversation is added at its END for a model, so that what the provider has cached of its beginning stays: a reference or
// a definition in the result itself (Anthropic's deferred loading, OpenAI's client tool search). Every other model takes a loaded tool in the list
// before the whole conversation, which costs all of the cache once: there a search only lists, and the model loads the one it wants by its name. A
// model the catalog doesn't know is one of those.
import { rowForTag } from "./provider-selection";

export function addsToolsAtEnd(model: string | undefined): boolean {
  const row = model === undefined ? undefined : rowForTag(model);
  return row?.deferredToolLoading?.value === true || row?.clientToolSearch?.value === true;
}
