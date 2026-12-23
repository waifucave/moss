import { expect, test } from "bun:test";
import { S } from "../client/strings";
import { whyFailed } from "../client/why-failed";

test("the browser's word for a page that didn't load, in a sentence a person can use; one it doesn't know has a plain one too", () => {
  const said: Record<string, string> = {
    ERR_NAME_NOT_RESOLVED: S.why.name, ERR_INTERNET_DISCONNECTED: S.why.offline, ERR_CONNECTION_REFUSED: S.why.refused, ERR_CONNECTION_TIMED_OUT: S.why.slow, ERR_TIMED_OUT: S.why.slow,
    ERR_ADDRESS_UNREACHABLE: S.why.unreachable, ERR_CONNECTION_RESET: S.why.ended, ERR_EMPTY_RESPONSE: S.why.ended, ERR_NETWORK_CHANGED: S.why.changed, ERR_BLOCKED_BY_CLIENT: S.why.blocked,
    ERR_PROXY_CONNECTION_FAILED: S.why.proxy, ERR_SOCKS_CONNECTION_FAILED: S.why.proxy, ERR_CERT_DATE_INVALID: S.why.certificate, ERR_SSL_PROTOCOL_ERROR: S.why.secure, ERR_TOO_MANY_REDIRECTS: S.why.redirects,
    ERR_SOMETHING_NEW: S.why.other, "error -9": S.why.other,
  };
  for (const [reason, words] of Object.entries(said)) expect([reason, whyFailed(reason)]).toEqual([reason, words]);
  for (const words of Object.values(S.why)) expect(words).not.toMatch(/ERR_/);
});
