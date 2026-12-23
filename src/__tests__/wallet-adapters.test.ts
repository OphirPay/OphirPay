// SPDX-License-Identifier: MIT

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { albedoConnector } from "@/lib/wallets/albedo";
import { freighterConnector } from "@/lib/wallets/freighter";
import { lobstrConnector } from "@/lib/wallets/lobstr";
import { rabetConnector } from "@/lib/wallets/rabet";
import { xBullConnector } from "@/lib/wallets/xbull";

const PUBLIC_KEY = "GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSTUVW";
const PASSPHRASE = "Test SDF Network ; September 2015";
const win = window as unknown as Record<string, unknown>;

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_STELLAR_NETWORK", "TESTNET");
});

afterEach(() => {
  delete win.freighter;
  delete win.albedo;
  delete win.xBullSDK;
  delete win.rabet;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe.each([
  ["freighter", freighterConnector],
  ["xbull", xBullConnector],
  ["rabet", rabetConnector],
])("%s when the wallet is missing", (_name, connector) => {
  it("is unavailable", () => {
    expect(connector.isAvailable()).toBe(false);
  });

  it("rejects connect with an install hint", async () => {
    await expect(connector.connect()).rejects.toThrow(/not installed/i);
  });
});

describe("albedo when the SDK is missing", () => {
  it("rejects connect", async () => {
    await expect(albedoConnector.connect()).rejects.toThrow(/not loaded/i);
  });
});

describe("connect resolves publicKey and network", () => {
  it("freighter", async () => {
    win.freighter = {
      requestAccess: vi.fn(async () => "ok"),
      getAddress: vi.fn(async () => PUBLIC_KEY),
      getNetwork: vi.fn(async () => "TESTNET"),
    };
    await expect(freighterConnector.connect()).resolves.toEqual({
      publicKey: PUBLIC_KEY,
      network: "TESTNET",
    });
  });

  it("xbull", async () => {
    win.xBullSDK = { connect: vi.fn(async () => PUBLIC_KEY) };
    await expect(xBullConnector.connect()).resolves.toEqual({
      publicKey: PUBLIC_KEY,
      network: "TESTNET",
    });
  });

  it("rabet", async () => {
    win.rabet = { connect: vi.fn(async () => ({ publicKey: PUBLIC_KEY })) };
    await expect(rabetConnector.connect()).resolves.toEqual({
      publicKey: PUBLIC_KEY,
      network: "TESTNET",
    });
  });

  it("albedo", async () => {
    win.albedo = { publicKey: vi.fn(async () => ({ pubkey: PUBLIC_KEY })) };
    await expect(albedoConnector.connect()).resolves.toEqual({
      publicKey: PUBLIC_KEY,
      network: "TESTNET",
    });
  });
});

describe("a user rejection rejects connect with a clear error", () => {
  it("freighter", async () => {
    win.freighter = {
      requestAccess: vi.fn(async () => {
        throw new Error("User declined access");
      }),
    };
    await expect(freighterConnector.connect()).rejects.toThrow("User declined access");
  });

  it("xbull", async () => {
    win.xBullSDK = {
      connect: vi.fn(async () => {
        throw new Error("User rejected");
      }),
    };
    await expect(xBullConnector.connect()).rejects.toThrow("User rejected");
  });

  it("rabet", async () => {
    win.rabet = {
      connect: vi.fn(async () => {
        throw new Error("User rejected");
      }),
    };
    await expect(rabetConnector.connect()).rejects.toThrow("User rejected");
  });

  it("albedo", async () => {
    win.albedo = {
      publicKey: vi.fn(async () => {
        throw new Error("User rejected");
      }),
    };
    await expect(albedoConnector.connect()).rejects.toThrow("User rejected");
  });
});

describe("signTransaction forwards the network settings", () => {
  it("freighter passes network and networkPassphrase", async () => {
    const signTransaction = vi.fn(async () => "signed-xdr");
    win.freighter = { signTransaction };
    await expect(
      freighterConnector.signTransaction("AAAA", {
        network: "TESTNET",
        networkPassphrase: PASSPHRASE,
      }),
    ).resolves.toBe("signed-xdr");
    expect(signTransaction).toHaveBeenCalledWith("AAAA", {
      network: "TESTNET",
      networkPassphrase: PASSPHRASE,
    });
  });

  it("rabet passes network and networkPassphrase", async () => {
    const sign = vi.fn(async () => ({ xdr: "signed-xdr" }));
    win.rabet = { sign };
    await expect(
      rabetConnector.signTransaction("AAAA", {
        network: "TESTNET",
        networkPassphrase: PASSPHRASE,
      }),
    ).resolves.toBe("signed-xdr");
    expect(sign).toHaveBeenCalledWith("AAAA", "TESTNET", PASSPHRASE);
  });
});

describe("lobstr connect", () => {
  function openPopup() {
    const popup = { close: vi.fn() } as unknown as Window;
    vi.spyOn(window, "open").mockReturnValue(popup);
    return popup;
  }

  it("removes its message listener after success", async () => {
    vi.useFakeTimers();
    openPopup();
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");

    const pending = lobstrConnector.connect();
    const handler = add.mock.calls.find((call) => call[0] === "message")?.[1];
    expect(handler).toBeDefined();

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "https://lobstr.co",
        data: { type: "lobstr:connected", publicKey: PUBLIC_KEY },
      }),
    );

    await expect(pending).resolves.toEqual({ publicKey: PUBLIC_KEY, network: "TESTNET" });
    expect(remove).toHaveBeenCalledWith("message", handler);
  });

  it("removes its message listener and closes the popup after timeout", async () => {
    vi.useFakeTimers();
    const popup = openPopup();
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");

    const pending = lobstrConnector.connect();
    const handler = add.mock.calls.find((call) => call[0] === "message")?.[1];
    const assertion = expect(pending).rejects.toThrow(/timed out/i);

    await vi.advanceTimersByTimeAsync(120_000);
    await assertion;
    expect(remove).toHaveBeenCalledWith("message", handler);
    expect((popup as unknown as { close: () => void }).close).toHaveBeenCalled();
  });
});
