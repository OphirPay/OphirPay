// SPDX-License-Identifier: MIT

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import SendPage from "@/app/send/page";

const VALID_ADDRESS = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

const { mockUseSearchParams, mockWallet } = vi.hoisted(() => ({
  mockUseSearchParams: vi.fn(() => new URLSearchParams("")),
  mockWallet: {
    connected: true,
    publicKey: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
    network: "TESTNET",
    balance: "100.0000000" as string | null,
    subentryCount: 0,
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/send",
  useSearchParams: mockUseSearchParams,
}));

vi.mock("@/hooks/useMultiWallet", () => ({
  useWallet: () => ({
    wallet: mockWallet,
    fetchBalance: vi.fn(),
  }),
}));

vi.mock("@/lib/wallets", () => ({
  getWalletConnector: vi.fn(),
}));

vi.mock("@/lib/stellar", () => ({
  isValidStellarAddress: (addr: string) => /^G[A-Z0-9]{55}$/.test(addr),
  accountExists: vi.fn().mockResolvedValue(true),
  fetchAssetBalance: vi.fn().mockResolvedValue("50.0000000"),
  buildPaymentTx: vi.fn(),
  buildPathPaymentStrictSendTx: vi.fn(),
  findStrictSendPath: vi.fn().mockResolvedValue(null),
  parseSubmissionError: (e: unknown) => String(e),
  submitSignedTx: vi.fn(),
  getStellarExplorerUrl: vi.fn(),
  getPreferredStellarExplorer: vi.fn(() => "stellar.expert"),
  NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
  STELLAR_NETWORK: "TESTNET",
  XLM_STROOPS: 10000000,
  SPONSOR_MIN_STARTING_BALANCE: "1",
}));

vi.mock("@/lib/contracts", () => ({
  recordPaymentOnChain: vi.fn(),
}));

vi.mock("@/hooks/useFeeStats", () => ({
  useFeeStats: () => ({
    snapshot: {
      tiers: {
        baseFee: 100,
        low: 100,
        recommended: 100,
        fast: 150,
        percentiles: { low: "p50", recommended: "p90", fast: "p99" },
      },
      congestion: "low",
      ledgerCapacityUsage: 0.1,
      source: "horizon",
      stale: false,
      fetchedAt: "2026-01-01T00:00:00.000Z",
      basis: "p90 of recently charged fees",
    },
    isLoading: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

vi.mock("@/lib/fee-estimator", () => ({
  estimateTransactionFee: vi.fn().mockResolvedValue({
    baseFee: "100",
    networkCongestion: "low",
  }),
}));

vi.mock("@/components/ui/Toast", () => ({
  useToast: () => ({
    success: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock("@/components/ui/CopyButton", () => ({
  CopyButton: () => null,
}));

vi.mock("@/hooks/useApiQuery", () => ({
  useApiQuery: () => ({
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  }),
  useApiMutation: () => ({
    mutateAsync: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/components/AssetSelector", () => ({
  AssetSelector: () => null,
}));

vi.mock("next/link", () => {
  const Link = ({
    children,
    ...props
  }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a {...props}>{children}</a>
  );
  return { __esModule: true, default: Link };
});

function renderPage(searchParams = "") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  mockUseSearchParams.mockReturnValue(new URLSearchParams(searchParams));
  return render(
    <QueryClientProvider client={queryClient}>
      <SendPage />
    </QueryClientProvider>
  );
}

describe("SendPage balance validation", () => {
  beforeEach(() => {
    mockWallet.balance = "100.0000000";
    mockWallet.subentryCount = 0;
  });

  it("shows an inline error and disables submit when sending the full balance", async () => {
    renderPage();
    fireEvent.change(await screen.findByPlaceholderText(/G\.\.\./i), {
      target: { value: VALID_ADDRESS },
    });
    fireEvent.change(screen.getByTestId("amount-input"), {
      target: { value: "100" },
    });

    const error = await screen.findByTestId("balance-error");
    expect(error).toHaveTextContent("Insufficient balance");
    expect(error).toHaveTextContent("98.99999 XLM");
    expect(screen.getByTestId("send-btn")).toBeDisabled();
  });

  it("fills the spendable amount with Max and clears the error", async () => {
    renderPage();
    fireEvent.change(await screen.findByPlaceholderText(/G\.\.\./i), {
      target: { value: VALID_ADDRESS },
    });

    const maxButton = screen.getByTestId("max-amount-btn");
    await waitFor(() => expect(maxButton).not.toBeDisabled());
    fireEvent.click(maxButton);

    expect(screen.getByTestId("amount-input")).toHaveValue(98.99999);
    expect(screen.queryByTestId("balance-error")).not.toBeInTheDocument();
    expect(screen.getByTestId("send-btn")).not.toBeDisabled();
  });

  it("accounts for subentry reserves in the spendable balance", async () => {
    mockWallet.balance = "10";
    mockWallet.subentryCount = 5;

    renderPage();
    fireEvent.change(await screen.findByPlaceholderText(/G\.\.\./i), {
      target: { value: VALID_ADDRESS },
    });
    fireEvent.change(screen.getByTestId("amount-input"), {
      target: { value: "9" },
    });

    const error = await screen.findByTestId("balance-error");
    expect(error).toHaveTextContent("6.49999 XLM");
    expect(error).toHaveTextContent("3.5 XLM");
  });

  it("compares non-native asset amounts against the asset balance", async () => {
    renderPage(`dest=${VALID_ADDRESS}&asset=USDC&amount=60`);

    const error = await screen.findByTestId("balance-error");
    expect(error).toHaveTextContent("Insufficient USDC balance");
    expect(error).toHaveTextContent("50.0000000 USDC");
    expect(screen.getByTestId("send-btn")).toBeDisabled();
  });
});
