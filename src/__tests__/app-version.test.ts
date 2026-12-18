// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  getAppVersion,
  getAppVersionInfo,
  getCommitSha,
} from "@/lib/app-version";

import packageJson from "../../package.json";

describe("app-version (#2240)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("getAppVersion", () => {
    it("prefers NEXT_PUBLIC_APP_VERSION over package.json version", () => {
      vi.stubEnv("NEXT_PUBLIC_APP_VERSION", "  2.4.0-rc1  ");
      expect(getAppVersion()).toBe("2.4.0-rc1");
    });

    it("falls back to package.json version when NEXT_PUBLIC_APP_VERSION is unset or blank", () => {
      vi.stubEnv("NEXT_PUBLIC_APP_VERSION", "   ");
      expect(getAppVersion()).toBe(packageJson.version);
    });
  });

  describe("getCommitSha", () => {
    it("checks GIT_SHA, VERCEL_GIT_COMMIT_SHA, NEXT_PUBLIC_GIT_SHA, and GITHUB_SHA in order and trims to 7 chars", () => {
      vi.stubEnv("GIT_SHA", "  abcdef1234567890  ");
      vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "1111111111");
      vi.stubEnv("NEXT_PUBLIC_GIT_SHA", "2222222222");
      vi.stubEnv("GITHUB_SHA", "3333333333");
      expect(getCommitSha()).toBe("abcdef1");

      vi.stubEnv("GIT_SHA", "");
      expect(getCommitSha()).toBe("1111111");

      vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
      expect(getCommitSha()).toBe("2222222");

      vi.stubEnv("NEXT_PUBLIC_GIT_SHA", "");
      expect(getCommitSha()).toBe("3333333");
    });

    it("returns 'unknown' when no commit SHA env vars are set", () => {
      vi.stubEnv("GIT_SHA", "");
      vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
      vi.stubEnv("NEXT_PUBLIC_GIT_SHA", "");
      vi.stubEnv("GITHUB_SHA", "");
      expect(getCommitSha()).toBe("unknown");
    });
  });

  describe("getAppVersionInfo", () => {
    it("returns combined version and commit metadata", () => {
      vi.stubEnv("NEXT_PUBLIC_APP_VERSION", "9.9.9");
      vi.stubEnv("GIT_SHA", "deadbeefcafe");
      expect(getAppVersionInfo()).toEqual({
        version: "9.9.9",
        commit: "deadbee",
      });
    });
  });
});
