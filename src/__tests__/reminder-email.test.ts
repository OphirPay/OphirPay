// SPDX-License-Identifier: MIT
import { describe, expect, it } from "vitest";
import { buildReminderEmail } from "@/lib/reminder-email";

describe("buildReminderEmail", () => {
  it("escapes HTML tags in description, amount, and assetCode", () => {
    const rawTag = "<" + "script>test</" + "script>";
    const email = buildReminderEmail(
      {
        amount: "100<b>",
        assetCode: 'USDC"1',
        description: `${rawTag} & invoice`,
      },
      "/pay/GABC?requestId=req_1",
    );

    expect(email.html).not.toContain(rawTag);
    expect(email.html).toContain("&lt;script&gt;test&lt;/script&gt; &amp; invoice");
    expect(email.html).toContain("100&lt;b&gt; USDC&quot;1");
    expect(email.text).toContain(`${rawTag} & invoice`);
  });

  it("omits description paragraph when description is null", () => {
    const email = buildReminderEmail(
      { amount: 25, assetCode: "XLM", description: null },
      "/pay/GABC?requestId=req_2",
    );

    expect(email.subject).toBe("Reminder: payment of 25 XLM is due");
    expect(email.html).toBe(
      '<p>This is a reminder that a payment of <strong>25 XLM</strong> is due.</p><p><a href="/pay/GABC?requestId=req_2">View and pay this request</a></p>',
    );
  });
});
