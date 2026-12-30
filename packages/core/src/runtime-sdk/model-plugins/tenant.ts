// Names only. Keys remain in each bundled plugin's existing credential slot.
export const TENANTS = ["alibaba-us", "azure-anthropic", "azure-openai", "cloudflare-workers-ai", "snowflake-cortex"] as const;
/** What the key is called where it isn't an API key. */
export const tenantKeyHelp: Readonly<Record<string, string>> = {
  "cloudflare-workers-ai": "A Cloudflare API token that may use Workers AI. MOSS keeps it in your credential store and adds it to Cloudflare's requests itself.",
  "snowflake-cortex": "A Snowflake programmatic access token. MOSS keeps it in your credential store and adds it to Snowflake's requests itself.",
};
export type TenantProfile = {
  baseUrl: string;
  deployments?: Record<string, string>;
  apiVersion?: string;
  modelId?: string;
};

const field = (title: string, description: string, required = false) => ({ type: "string", title, description, required });
const resource = field("Azure resource name", "Enter the resource name, without the rest of the address.", true);
const deployments = field("Deployment names", "If the deployment differs from the model ID, enter model=deployment. Separate pairs with commas.");

export const tenantSettings = {
  "alibaba-us": {
    workspaceId: field("Workspace ID", "Enter the workspace ID from your Virginia endpoint.", true),
    modelId: field("Model ID", "Enter the model ID enabled in this workspace.", true),
  },
  "azure-anthropic": { resource, deployments },
  "cloudflare-workers-ai": { accountId: field("Account ID", "Enter the account ID from your Cloudflare dashboard.", true) },
  "snowflake-cortex": {
    accountIdentifier: field("Account identifier", "Enter your organization and account name with a hyphen between them, for example myorg-account1. Write any underscore as a hyphen.", true),
  },
  "azure-openai": {
    resource, deployments,
    apiVersion: field("API version", "Leave blank for OpenAI v1. For a classic deployment, enter its API version."),
  },
};

const name = (value: unknown) => typeof value === "string" ? value.trim() : "";
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,159}$/;

/** What the person typed, where it can be one label of a host's name. */
export function hostLabel(value: unknown): string | undefined {
  const text = name(value);
  return label.test(text) ? text.toLowerCase() : undefined;
}

export function tenantProfile(provider: string, fields: Record<string, unknown> | undefined): TenantProfile | undefined {
  if (!fields) return undefined;
  if (provider === "alibaba-us") {
    const workspace = name(fields.workspaceId), modelId = name(fields.modelId);
    if (!label.test(workspace) || !identifier.test(modelId)) return undefined;
    return { baseUrl: `https://${workspace}.us-east-1.maas.aliyuncs.com/compatible-mode/v1`, modelId };
  }
  if (provider === "cloudflare-workers-ai") {
    const account = name(fields.accountId);
    return /^[0-9a-f]{32}$/i.test(account) ? { baseUrl: `https://api.cloudflare.com/client/v4/accounts/${account}/ai/v1` } : undefined;
  }
  if (provider === "snowflake-cortex") {
    const account = hostLabel(fields.accountIdentifier);
    return account === undefined ? undefined : { baseUrl: `https://${account}.snowflakecomputing.com/api/v2/cortex/v1` };
  }
  if (provider !== "azure-openai" && provider !== "azure-anthropic") return undefined;
  const host = name(fields.resource);
  if (!label.test(host)) return undefined;
  const pairs = name(fields.deployments);
  const map: Record<string, string> = Object.create(null);
  if (pairs) for (const pair of pairs.split(",")) {
    const [key, deployment, ...extra] = pair.split("=").map(name);
    if (!key || !deployment || extra.length || !identifier.test(key) || !identifier.test(deployment) || Object.hasOwn(map, key)) return undefined;
    map[key] = deployment;
  }
  const names = pairs ? { deployments: map } : {};
  if (provider === "azure-anthropic") return { baseUrl: `https://${host}.services.ai.azure.com/anthropic`, ...names };
  const version = name(fields.apiVersion);
  if (version && version !== "v1" && !/^\d{4}-\d{2}-\d{2}(?:-preview)?$/.test(version)) return undefined;
  const baseUrl = `https://${host}.openai.azure.com`;
  return version && version !== "v1" ? { baseUrl, apiVersion: version, ...names } : { baseUrl: baseUrl + "/openai/v1", ...names };
}

/** The picker and the session agree on the same deployment. On Foundry the
 *  deployment name is the model in the Messages request. Azure OpenAI takes
 *  the map on the connection, including when a session switches model. */
export function tenantRoute(provider: string, model: string, profile?: TenantProfile) {
  if (!profile) return undefined;
  const { modelId, ...connection } = profile;
  const deployment = profile.deployments?.[model];
  if (provider === "azure-anthropic") return {
    model: deployment ?? model,
    connection: { baseUrl: profile.baseUrl },
    allowUnlisted: !!deployment,
  };
  if (provider === "alibaba-us") return { model, connection, allowUnlisted: model === modelId };
  return { model, connection: { ...connection, ...(profile.apiVersion && !profile.deployments ? { deployment: model } : {}) }, allowUnlisted: false };
}
