import { expect, test } from "bun:test";
import { loadCatalog } from "@waifucave/clover-provider-catalog";
import { credentialRefFor } from "../../../src/runtime-sdk/keychain";
import { modelPluginFolder } from "../../../src/runtime-sdk/model-plugins/bundled";
import { tenantProfile, tenantRoute } from "../../../src/runtime-sdk/model-plugins/tenant";
import { generateModelPlugins } from "../../../src/runtime-sdk/model-plugins/generate";
import { catalogModelListings } from "../../../src/runtime-sdk/models-list";

test("the new and returning providers have their own key and only their own settings", () => {
  const all = generateModelPlugins();
  const expected = {
    "alibaba-us": ["modelId", "workspaceId"], "azure-anthropic": ["deployments", "resource"],
    "azure-openai": ["apiVersion", "deployments", "resource", "websocket", "wordsDeployment"], "alibaba": ["workspaceId"],
    "cloudflare-workers-ai": ["accountId"], "snowflake-cortex": ["accountIdentifier"],
    "stepfun-intl": [], "tencent-tokenhub-intlsite": [], "tencent-tokenhub-intlsite-anthropic": [],
    "hyperbolic": [], "siliconflow-cn": [],
  };
  for (const [id, keys] of Object.entries(expected)) {
    expect(modelPluginFolder(id).length).toBeLessThanOrEqual(40);
    const manifest = JSON.parse(all.get(modelPluginFolder(id))!["moss.json"]);
    expect([id, Object.keys(manifest.settings ?? {}).sort()]).toEqual([id, keys]);
    expect(manifest.contributes.models[0].provider).toBe(id);
    expect(manifest.contributes.models[0].auth[0].method).toBe("api-key");
    expect(credentialRefFor(id)).toBeDefined();
  }
});

test("each Azure model carries its own deployment and an Alibaba workspace lists its model", () => {
  expect(tenantProfile("azure-openai", { resource: "east", deployments: "gpt-4o=chat, gpt-4.1=work" })).toEqual({
    baseUrl: "https://east.openai.azure.com/openai/v1", deployments: { "gpt-4o": "chat", "gpt-4.1": "work" },
  });
  expect(tenantProfile("azure-openai", { resource: "east", apiVersion: "2024-10-21", deployments: "gpt-4o=desk" })?.baseUrl).toBe("https://east.openai.azure.com");
  expect(tenantProfile("azure-anthropic", { resource: "team", deployments: "claude-opus-5-6=work" })).toEqual({
    baseUrl: "https://team.services.ai.azure.com/anthropic", deployments: { "claude-opus-5-6": "work" },
  });
  expect(tenantProfile("alibaba-us", { workspaceId: "studio", modelId: "qwen-example" })).toEqual({
    baseUrl: "https://studio.us-east-1.maas.aliyuncs.com/compatible-mode/v1", modelId: "qwen-example",
  });
  expect(tenantProfile("azure-openai", { resource: "east", deployments: "bad pair" })).toBeUndefined();
  expect(tenantProfile("alibaba-us", { workspaceId: "studio" })).toBeUndefined();
  const foundry = tenantProfile("azure-anthropic", { resource: "team", deployments: "claude-opus-5-6=work" });
  expect(tenantRoute("azure-anthropic", "claude-opus-5-6", foundry)).toMatchObject({ model: "work", allowUnlisted: true });
  const azure = tenantProfile("azure-openai", { resource: "team", deployments: "gpt-4o=chat,gpt-4.1=work" });
  expect(tenantRoute("azure-openai", "gpt-4o", azure)?.connection).toMatchObject({ deployments: { "gpt-4o": "chat", "gpt-4.1": "work" } });
});

test("a Snowflake account and a Cloudflare one are the person's own; what can't be one makes no address", () => {
  expect(tenantProfile("snowflake-cortex", { accountIdentifier: " MyOrg-Account1 " })).toEqual({ baseUrl: "https://myorg-account1.snowflakecomputing.com/api/v2/cortex/v1" });
  for (const accountIdentifier of ["", "my_account", "a.b", "myorg/account"]) expect(tenantProfile("snowflake-cortex", { accountIdentifier })).toBeUndefined();
  const id = "0123456789abcdef0123456789abcdef";
  expect(tenantProfile("cloudflare-workers-ai", { accountId: id })).toEqual({ baseUrl: `https://api.cloudflare.com/client/v4/accounts/${id}/ai/v1` });
  for (const accountId of ["", "account", `${id}/../x`]) expect(tenantProfile("cloudflare-workers-ai", { accountId })).toBeUndefined();
});

test("the SiliconFlow China picker uses the signed-in account’s advertised model ids", () => {
  const models = catalogModelListings(loadCatalog(), new Set(["siliconflow-cn"]), undefined,
    id => id === "siliconflow-cn" ? new Map([["vendor/chat", new Set<string>()]]) : undefined);
  expect(models.some(m => m.id === "siliconflow-cn/vendor/chat" && m.signedIn)).toBe(true);
});
