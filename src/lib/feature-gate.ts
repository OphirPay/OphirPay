// SPDX-License-Identifier: MIT

import { errorResponse } from "@/lib/api-response";
import { ERROR_CODES } from "@/lib/error-codes";
import { type FeatureFlag, isFeatureEnabled } from "@/lib/feature-flags";

/** Returns a FEATURE_NOT_ENABLED response when the flag is off, otherwise null. */
export function requireFeature(flag: FeatureFlag) {
  if (isFeatureEnabled(flag)) return null;
  return errorResponse(
    ERROR_CODES.FEATURE_NOT_ENABLED,
    "This feature is not enabled on this deployment.",
    404
  );
}
