// What MOSS says of itself to a service that signs apps in by their published description (a client ID metadata document): the address is the app's id, and
// the service reads who asks there ("MOSS wants to access your account"). The document itself is the site's file `services/site/public/oauth-client.json`,
// served at that address; a row holds the two equal. The way back carries no port: each environment's sign-in listens on one of its own, and a service has to
// allow any for a loopback address (RFC 8252, 7.3).
export const MOSS_MCP_CLIENT_METADATA_URL = "https://moss.waifucave.com/oauth-client.json";

export const MOSS_MCP_CLIENT_DOCUMENT = {
  client_id: MOSS_MCP_CLIENT_METADATA_URL,
  client_name: "MOSS",
  client_uri: "https://moss.waifucave.com",
  redirect_uris: ["http://127.0.0.1/callback"],
  grant_types: ["authorization_code", "refresh_token"],
  response_types: ["code"],
  token_endpoint_auth_method: "none",
} as const;
