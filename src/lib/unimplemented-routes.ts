// SPDX-License-Identifier: MIT

/**
 * Mutating HTTP handlers that are intentionally not implemented and always
 * respond with `501 Not Implemented` without changing state.
 *
 * These are kept separate from the CSRF registry because they perform no
 * mutation, so there is nothing for CSRF to protect; the conformance and CSRF
 * drift guards still require every exported mutating handler to be accounted
 * for in exactly one registry.
 */

export type MutatingMethod = "POST" | "PUT" | "PATCH" | "DELETE";

export interface UnimplementedRoute {
  method: MutatingMethod;
  path: string;
  routeFile: string;
  reason: string;
}

export const UNIMPLEMENTED_ROUTES: UnimplementedRoute[] = [
  {
    method: "POST",
    path: "/api/settings",
    routeFile: "settings/route.ts",
    reason:
      "Per-user settings persistence is not implemented; the handler always returns 501 and performs no writes.",
  },
];
