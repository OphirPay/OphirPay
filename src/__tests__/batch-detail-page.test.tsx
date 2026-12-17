// SPDX-License-Identifier: MIT

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import BatchDetailPage from "@/app/batches/[id]/page";

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: "batch_123" }),
}));

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <BatchDetailPage />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

describe("BatchDetailPage", () => {
  it("renders item amounts returned as decimal strings", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({
        success: true,
        data: {
          id: "batch_123",
          userId: "user_123",
          name: "Payroll Jan",
          description: null,
          status: "COMPLETED",
          createdAt: "2026-08-01T00:00:00.000Z",
          updatedAt: "2026-08-01T00:00:00.000Z",
          items: [
            {
              id: "pay_1",
              amount: "12500.5",
              assetCode: "XLM",
              status: "sent",
            },
          ],
          progress: {
            total: 1,
            pending: 0,
            sent: 1,
            failed: 0,
            percentComplete: 100,
          },
        },
        meta: { timestamp: "2026-08-01T00:00:00.000Z" },
      })
    );

    renderPage();

    expect(await screen.findByText("12,500.50 XLM")).toBeInTheDocument();
  });
});
