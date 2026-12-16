// SPDX-License-Identifier: MIT

import { describe, expect, it } from "vitest";

import {
  CONTACT_NAME_MAX_LENGTH,
  contactNameSchema,
  contactSchema,
  sanitizeContactName,
} from "@/lib/validation/contact";

const VALID_STELLAR = "GDV4VOJNQL7UAPHPOH7BLFOG3CJZ2A65FCHTYWPHZVMQ3OQG5W757FCE";

describe("Contact name sanitization and validation (Issue #1949)", () => {
  describe("sanitizeContactName", () => {
    it("strips script tags and their contents", () => {
      expect(sanitizeContactName("<script>alert('xss')</script>Alice")).toBe("Alice");
      expect(sanitizeContactName("Bob<script src='evil.js'></script>")).toBe("Bob");
    });

    it("strips HTML formatting tags", () => {
      expect(sanitizeContactName("<b>Charlie</b>")).toBe("Charlie");
      expect(sanitizeContactName("<i>Dave</i> <img src=x onerror=alert(1)>")).toBe("Dave");
    });

    it("escapes special HTML characters (&, <, >, \", ')", () => {
      expect(sanitizeContactName("Alice & Bob")).toBe("Alice &amp; Bob");
      expect(sanitizeContactName("x < y > z")).toBe("x &lt; y &gt; z");
      expect(sanitizeContactName('"Quote" and \'Single\'')).toBe(
        "&quot;Quote&quot; and &#x27;Single&#x27;"
      );
    });

    it("handles empty or non-string inputs safely", () => {
      expect(sanitizeContactName("")).toBe("");
      expect(sanitizeContactName(null as unknown as string)).toBe("");
      expect(sanitizeContactName(undefined as unknown as string)).toBe("");
    });
  });

  describe("contactNameSchema", () => {
    it("accepts names up to 64 characters", () => {
      const validName = "A".repeat(64);
      const result = contactNameSchema.safeParse(validName);
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toBe(validName);
      }
    });

    it("rejects names greater than 64 characters", () => {
      const longName = "A".repeat(65);
      const result = contactNameSchema.safeParse(longName);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].message).toContain(
          `Contact name must be ${CONTACT_NAME_MAX_LENGTH} characters or fewer`
        );
      }
    });

    it("rejects empty names", () => {
      expect(contactNameSchema.safeParse("").success).toBe(false);
      expect(contactNameSchema.safeParse("   ").success).toBe(false);
    });

    it("sanitizes HTML tags during parsing", () => {
      const result = contactNameSchema.safeParse("<script>alert(1)</script>John Doe");
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).toBe("John Doe");
      }
    });
  });

  describe("contactSchema", () => {
    it("accepts valid contact payload with name and address", () => {
      const result = contactSchema.safeParse({
        name: "Alice Cooper",
        address: VALID_STELLAR,
      });
      expect(result.success).toBe(true);
    });

    it("accepts label and publicKey aliases", () => {
      const result = contactSchema.safeParse({
        label: "Bob Dylan",
        publicKey: VALID_STELLAR,
        memo: "12345",
      });
      expect(result.success).toBe(true);
    });

    it("rejects contacts without name or label", () => {
      const result = contactSchema.safeParse({
        address: VALID_STELLAR,
      });
      expect(result.success).toBe(false);
    });

    it("rejects contacts with invalid Stellar address", () => {
      const result = contactSchema.safeParse({
        name: "Charlie",
        address: "INVALID_ADDRESS",
      });
      expect(result.success).toBe(false);
    });

    it("rejects contacts with name exceeding 64 chars", () => {
      const result = contactSchema.safeParse({
        name: "A".repeat(65),
        address: VALID_STELLAR,
      });
      expect(result.success).toBe(false);
    });
  });
});
