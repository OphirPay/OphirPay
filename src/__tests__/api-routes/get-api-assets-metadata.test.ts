// SPDX-License-Identifier: MIT

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/asset-metadata", () => ({
  resolveAssetMetadata: vi.fn(),
}));

import { GET } from "@/app/api/assets/metadata/route";
import * as assetMetadata from "@/lib/asset-metadata";

const VALID_ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

describe("API Route: GET /api/assets/metadata (#2229)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 400 when code or issuer is missing", async () => {
    const missingCode = await GET(
      new Request(`http://localhost/api/assets/metadata?issuer=${VALID_ISSUER}`),
    );
    expect(missingCode.status).toBe(400);

    const missingIssuer = await GET(
      new Request("http://localhost/api/assets/metadata?code=USDC"),
    );
    expect(missingIssuer.status).toBe(400);
  });

  it("returns 400 when code is longer than 12 characters", async () => {
    const res = await GET(
      new Request(
        `http://localhost/api/assets/metadata?code=TOOLONGASSETCODE&issuer=${VALID_ISSUER}`,
      ),
    );
    expect(res.status).toBe(400);
    expect(assetMetadata.resolveAssetMetadata).not.toHaveBeenCalled();
  });

  it("returns 400 when issuer is not a valid Stellar public key", async () => {
    const res = await GET(
      new Request("http://localhost/api/assets/metadata?code=USDC&issuer=NOT_A_STELLAR_KEY"),
    );
    expect(res.status).toBe(400);
    expect(assetMetadata.resolveAssetMetadata).not.toHaveBeenCalled();
  });

  it("returns resolved metadata on success", async () => {
    vi.mocked(assetMetadata.resolveAssetMetadata).mockResolvedValueOnce({
      code: "USDC",
      issuer: VALID_ISSUER,
      name: "USD Coin",
      image: "https://centre.io/usdc.png",
      domain: "centre.io",
      source: "toml",
    } as never);

    const res = await GET(
      new Request(`http://localhost/api/assets/metadata?code=USDC&issuer=${VALID_ISSUER}`),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data).toEqual({
      code: "USDC",
      issuer: VALID_ISSUER,
      name: "USD Coin",
      image: "https://centre.io/usdc.png",
      domain: "centre.io",
      source: "toml",
    });
  });

  it("sanitizes unsafe image URLs from resolveAssetMetadata to null", async () => {
    vi.mocked(assetMetadata.resolveAssetMetadata).mockResolvedValueOnce({
      code: "EVIL",
      issuer: VALID_ISSUER,
      name: "Evil Token",
      image: "javascript:alert(1)",
      domain: "evil.example",
      source: "toml",
    } as never);

    const res = await GET(
      new Request(`http://localhost/api/assets/metadata?code=EVIL&issuer=${VALID_ISSUER}`),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.image).toBeNull();
    expect(body.data.name).toBe("Evil Token");
  });
});
