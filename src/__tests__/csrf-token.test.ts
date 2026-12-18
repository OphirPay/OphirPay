// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";

import {
  CSRF_COOKIE,
  CSRF_COOKIE_INSECURE,
  CSRF_HEADER,
  CSRF_TOKEN_HEX_LENGTH,
  getCsrfTokenFromCookies,
  getCsrfTokenFromHeaders,
  hasSessionCookie,
  isMutatingMethod,
  validateCsrfToken,
  verifyCsrfForRequest,
} from "@/lib/csrf-token";
import { SESSION_COOKIE_NAME } from "@/lib/session-cookie";

const VALID_TOKEN = "a".repeat(CSRF_TOKEN_HEX_LENGTH);
const OTHER_TOKEN = "b".repeat(CSRF_TOKEN_HEX_LENGTH);

describe("src/lib/csrf-token.ts", () => {
  it("classifies read-only vs mutating HTTP methods", () => {
    expect(isMutatingMethod("GET")).toBe(false);
    expect(isMutatingMethod("HEAD")).toBe(false);
    expect(isMutatingMethod("OPTIONS")).toBe(false);
    expect(isMutatingMethod("get")).toBe(false);

    expect(isMutatingMethod("POST")).toBe(true);
    expect(isMutatingMethod("PUT")).toBe(true);
    expect(isMutatingMethod("PATCH")).toBe(true);
    expect(isMutatingMethod("DELETE")).toBe(true);
    expect(isMutatingMethod("post")).toBe(true);
  });

  it("reads CSRF tokens from __Host-csrf and fallback csrf cookies", () => {
    expect(getCsrfTokenFromCookies(null)).toBeNull();
    expect(getCsrfTokenFromCookies(`${CSRF_COOKIE}=${VALID_TOKEN}`)).toBe(VALID_TOKEN);
    expect(getCsrfTokenFromCookies(`other=1; ${CSRF_COOKIE_INSECURE}=${VALID_TOKEN}`)).toBe(
      VALID_TOKEN,
    );
    expect(getCsrfTokenFromCookies("other=1")).toBeNull();
  });

  it("reads CSRF tokens from request headers", () => {
    const empty = new Headers();
    expect(getCsrfTokenFromHeaders(empty)).toBeNull();

    const withHeader = new Headers({ [CSRF_HEADER]: VALID_TOKEN });
    expect(getCsrfTokenFromHeaders(withHeader)).toBe(VALID_TOKEN);
  });

  it("validates matching 64-char hex tokens and rejects wrong length, non-hex, or mismatches", () => {
    expect(validateCsrfToken(null, VALID_TOKEN)).toBe(false);
    expect(validateCsrfToken(VALID_TOKEN, null)).toBe(false);
    expect(validateCsrfToken("short", "short")).toBe(false);
    expect(validateCsrfToken(VALID_TOKEN, "short")).toBe(false);
    expect(validateCsrfToken("z".repeat(CSRF_TOKEN_HEX_LENGTH), VALID_TOKEN)).toBe(false);
    expect(validateCsrfToken(VALID_TOKEN, "z".repeat(CSRF_TOKEN_HEX_LENGTH))).toBe(false);
    expect(validateCsrfToken(VALID_TOKEN, OTHER_TOKEN)).toBe(false);
    expect(validateCsrfToken(VALID_TOKEN, VALID_TOKEN)).toBe(true);
  });

  it("detects presence of the session cookie", () => {
    expect(hasSessionCookie(null)).toBe(false);
    expect(hasSessionCookie("theme=dark")).toBe(false);
    expect(hasSessionCookie(`theme=dark; ${SESSION_COOKIE_NAME}=signed.jwt`)).toBe(true);
  });

  it("verifies full double-submit CSRF rules per request", () => {
    expect(verifyCsrfForRequest(new Request("http://localhost/api/test", { method: "GET" }))).toBe(
      true,
    );
    expect(
      verifyCsrfForRequest(
        new Request("http://localhost/api/test", {
          method: "POST",
          headers: { authorization: "Bearer ophir_live_key_123" },
        }),
      ),
    ).toBe(true);
    expect(
      verifyCsrfForRequest(
        new Request("http://localhost/api/test", {
          method: "POST",
          headers: { "x-cron-secret": "cron_secret" },
        }),
      ),
    ).toBe(true);
    expect(
      verifyCsrfForRequest(
        new Request("http://localhost/api/test", {
          method: "POST",
          headers: {
            cookie: `${CSRF_COOKIE}=${VALID_TOKEN}`,
            [CSRF_HEADER]: VALID_TOKEN,
          },
        }),
      ),
    ).toBe(true);
    expect(
      verifyCsrfForRequest(
        new Request("http://localhost/api/test", {
          method: "POST",
          headers: {
            cookie: `${CSRF_COOKIE}=${VALID_TOKEN}`,
            [CSRF_HEADER]: OTHER_TOKEN,
          },
        }),
      ),
    ).toBe(false);
  });
});
