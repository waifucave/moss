// The reason a page didn't load, in plain words: the browser's own word for it (`TabView.failed`, Chromium's `ERR_…`) to a sentence a person can use.
import { S } from "./strings";

const WORDS: readonly (readonly [RegExp, string])[] = [
  [/^ERR_(?:NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|ICANN_NAME_COLLISION|DNS_)/, S.why.name],
  [/^ERR_INTERNET_DISCONNECTED/, S.why.offline],
  [/^ERR_CONNECTION_REFUSED/, S.why.refused],
  [/^ERR_(?:CONNECTION_TIMED_OUT|TIMED_OUT)/, S.why.slow],
  [/^ERR_ADDRESS_(?:UNREACHABLE|INVALID)/, S.why.unreachable],
  [/^ERR_(?:CONNECTION_(?:RESET|CLOSED|ABORTED|FAILED)|EMPTY_RESPONSE|INVALID_HTTP_RESPONSE|HTTP2_|QUIC_)/, S.why.ended],
  [/^ERR_NETWORK_(?:CHANGED|IO_SUSPENDED)/, S.why.changed],
  [/^ERR_(?:BLOCKED_|ACCESS_DENIED|NETWORK_ACCESS_DENIED|UNSAFE_PORT|DISALLOWED_URL_SCHEME|UNKNOWN_URL_SCHEME)/, S.why.blocked],
  [/^ERR_(?:PROXY_|SOCKS_|TUNNEL_|MANDATORY_PROXY_|NO_SUPPORTED_PROXIES)/, S.why.proxy],
  [/^ERR_CERT_/, S.why.certificate],
  [/^ERR_(?:SSL_|BAD_SSL_)/, S.why.secure],
  [/^ERR_TOO_MANY_REDIRECTS/, S.why.redirects],
];

export function whyFailed(reason: string): string {
  return WORDS.find(([re]) => re.test(reason))?.[1] ?? S.why.other;
}
