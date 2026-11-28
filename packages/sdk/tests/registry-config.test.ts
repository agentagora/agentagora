/**
 * The client has no default registry: an unconfigured registry must fail
 * loudly instead of silently contacting a host the project does not control.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentAgoraClient } from "../src/client.js";

const env = (globalThis as { process: { env: Record<string, string | undefined> } }).process.env;

describe("AgentAgoraClient registry configuration", () => {
  // `delete`, not `= undefined`: process.env coerces assigned values to strings.
  const clearEnv = () => {
    // biome-ignore lint/performance/noDelete: process.env needs a real delete
    delete env.AGENTAGORA_TOKEN;
    // biome-ignore lint/performance/noDelete: process.env needs a real delete
    delete env.AGENTAGORA_REGISTRY;
  };
  beforeEach(clearEnv);
  afterEach(clearEnv);

  it("constructs without a registry (calls via registryResolver don't need one)", () => {
    expect(() => new AgentAgoraClient({ token: "t" })).not.toThrow();
  });

  it("throws a clear error when the registry is read but not configured", () => {
    const client = new AgentAgoraClient({ token: "t" });
    expect(() => client.registry).toThrow(/no registry configured/);
  });

  it("rejects resolve() when no registry is configured", async () => {
    const client = new AgentAgoraClient({ token: "t" });
    await expect(client.resolve("aid:example:alice/bot")).rejects.toThrow(/no registry configured/);
  });

  it("returns the explicitly configured registry", () => {
    const client = new AgentAgoraClient({ token: "t", registry: "https://registry.example.com" });
    expect(client.registry).toBe("https://registry.example.com");
  });

  it("fromEnv() reads AGENTAGORA_REGISTRY and has no fallback", () => {
    env.AGENTAGORA_TOKEN = "t";
    expect(() => AgentAgoraClient.fromEnv().registry).toThrow(/no registry configured/);
    env.AGENTAGORA_REGISTRY = "https://registry.example.com";
    expect(AgentAgoraClient.fromEnv().registry).toBe("https://registry.example.com");
  });
});
