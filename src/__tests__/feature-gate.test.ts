import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function gate(flagEnv: string | undefined, name: string) {
  vi.resetModules();
  if (flagEnv === undefined) vi.stubEnv(name, "");
  else vi.stubEnv(name, flagEnv);
  const { requireFeature } = await import("@/lib/feature-gate");
  return requireFeature;
}

describe("requireFeature", () => {
  it("returns FEATURE_NOT_ENABLED when webhooks are switched off", async () => {
    const requireFeature = await gate("false", "NEXT_PUBLIC_FEATURE_WEBHOOKS");
    const res = requireFeature("WEBHOOKS");
    expect(res).not.toBeNull();
    const body = await res!.json();
    expect(body.error.code).toBe("FEATURE_NOT_ENABLED");
  });

  it("returns FEATURE_NOT_ENABLED when recurring payments are switched off", async () => {
    const requireFeature = await gate("false", "NEXT_PUBLIC_FEATURE_RECURRING");
    expect(requireFeature("RECURRING_PAYMENTS")).not.toBeNull();
  });

  it("lets the request through by default", async () => {
    const requireFeature = await gate(undefined, "NEXT_PUBLIC_FEATURE_WEBHOOKS");
    expect(requireFeature("WEBHOOKS")).toBeNull();
    expect(requireFeature("RECURRING_PAYMENTS")).toBeNull();
  });
});
