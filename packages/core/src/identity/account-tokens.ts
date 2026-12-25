// The waifucave account token a plugin's keyed fetch adds (`net.fetch` with `auth: "waifucave"`, spec §5.4 item 84):
// one source per account client, minted per audience from the account session (`AccountClient.mint`, which never
// syncs) and cached per host for at most five minutes (`mintedTokenSource`). Signed out, it gives none, and the fetch
// fails `no_account`.
import { mintedTokenSource, type KeyedTokenSource } from "../contracts/secret-store";
import type { AccountClient } from "./account";

type Client = Pick<AccountClient, "mint"> & Partial<Pick<AccountClient, "watch">>;
const sources = new WeakMap<Client, KeyedTokenSource>();

/** This computer's account tokens, or undefined while no account is set up here. */
export function accountTokenSource(account: Client | undefined, clock: { now(): number }): KeyedTokenSource | undefined {
  if (account === undefined) return undefined;
  let source = sources.get(account);
  if (source === undefined) {
    const make = () => mintedTokenSource((audience) => account.mint(audience), clock);
    let minted = make();
    // Another account signed in, or none: a token kept from the last one never goes with the next one's requests.
    account.watch?.(() => { minted = make(); });
    source = { current: (audience) => minted.current(audience), newer: (generation, audience) => minted.newer(generation, audience) };
    sources.set(account, source);
  }
  return source;
}
