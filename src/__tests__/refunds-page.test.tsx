// SPDX-License-Identifier: MIT

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import RefundsPage from "@/app/refunds/page";

const mocks = vi.hoisted(() => ({
  requestRefund: vi.fn(),
  apiFetch: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("@/components/ui/Toast", () => ({
  useToast: () => ({ error: mocks.toastError, success: mocks.toastSuccess }),
}));

vi.mock("@/hooks/useMultiWallet", () => ({
  useWallet: () => ({
    wallet: {
      publicKey: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
      connected: true,
    },
  }),
}));

vi.mock("@/hooks/usePageTitle", () => ({
  usePageTitle: vi.fn(),
}));

vi.mock("@/hooks/useApiQuery", () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
  useApiQuery: () => ({
    data: [],
    isLoading: false,
    isError: false,
    refetch: vi.fn(),
  }),
}));

vi.mock("@/lib/contract-advanced", () => ({
  approveRefund: vi.fn(),
  processRefund: vi.fn(),
  rejectRefund: vi.fn(),
  requestRefund: (...args: unknown[]) => mocks.requestRefund(...args),
}));

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RefundsPage />
    </QueryClientProvider>
  );
}

async function openAndFillForm(reasonValue: string) {
  fireEvent.click(screen.getByRole("button", { name: "+ Request Refund" }));
  fireEvent.change(screen.getByPlaceholderText("e.g. 42"), {
    target: { value: "42" },
  });
  fireEvent.change(screen.getByPlaceholderText("e.g. 10000000"), {
    target: { value: "100" },
  });
  fireEvent.change(screen.getByRole("combobox"), {
    target: { value: reasonValue },
  });
  fireEvent.click(screen.getByRole("button", { name: "Submit Refund Request" }));
  await waitFor(() => expect(mocks.requestRefund).toHaveBeenCalledOnce());
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.requestRefund.mockResolvedValue({ success: true, data: 1 });
  mocks.apiFetch.mockResolvedValue({});
});

describe("RefundsPage reason code", () => {
  it("parses the selected reason code in base 10", async () => {
    renderPage();
    await openAndFillForm("3");

    expect(mocks.requestRefund.mock.calls[0][5]).toBe(3);
  });

  it("ignores an unparseable reason code instead of storing NaN", async () => {
    renderPage();
    await openAndFillForm("not-a-number");

    expect(mocks.requestRefund.mock.calls[0][5]).toBe(0);
    expect(Number.isNaN(mocks.requestRefund.mock.calls[0][5])).toBe(false);
  });
});
