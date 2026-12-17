// SPDX-License-Identifier: MIT
// Regression tests for issue #2335: batch validation must include the
// account reserve and batch network fee before asking the user to sign.

import { fireEvent, render, screen } from "@testing-library/react";
import type React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import NewBatchPage from "@/app/batches/new/page";

const RECIPIENT_ADDRESS = "G" + "B".repeat(55);
const SELF_ADDRESS = "G" + "C".repeat(55);

let walletBalance = "100.00001";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/batches/new",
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

vi.mock("@/hooks/useMultiWallet", () => ({
  useWallet: () => ({
    wallet: {
      connected: true,
      publicKey: SELF_ADDRESS,
      network: "TESTNET",
      balance: walletBalance,
      balanceLoading: false,
      activeWalletId: "freighter",
    },
    fetchBalance: vi.fn(),
    disconnect: vi.fn(),
  }),
}));

vi.mock("@/lib/wallets", () => ({
  getWalletConnector: vi.fn(),
}));

vi.mock("@/lib/stellar", () => ({
  isValidStellarAddress: (addr: string) => /^G[A-Z0-9]{55}$/.test(addr),
  buildBatchPaymentTx: vi.fn(),
  submitSignedTx: vi.fn(),
  getStellarExplorerUrl: vi.fn(),
  NETWORK_PASSPHRASE: "Test SDF Network ; September 2015",
}));

vi.mock("@/lib/fee-estimator", () => ({
  estimateTransactionFee: vi.fn().mockResolvedValue({
    recommendedFee: "100",
    basis: "p90 of recently charged fees",
    stale: false,
  }),
  estimateBatchFee: (count: number, baseFee = 100) => String(count * baseFee),
}));

function fillSingleRecipient(amount: string) {
  fireEvent.change(screen.getByPlaceholderText("G... destination address"), {
    target: { value: RECIPIENT_ADDRESS },
  });
  fireEvent.change(screen.getByPlaceholderText("0.00"), {
    target: { value: amount },
  });
}

function submitButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: /send batch payment/i });
}

describe("NewBatchPage balance reserve + fee validation (#2335)", () => {
  beforeEach(() => {
    walletBalance = "100.00001";
  });

  it("rejects a batch that leaves the account one stroop below reserve + fee", async () => {
    // Required: 99 XLM amount + 0.00001 XLM fee + 1 XLM reserve = 100.00001 XLM.
    walletBalance = "100.0000099";
    render(<NewBatchPage />);
    fillSingleRecipient("99");

    fireEvent.click(submitButton());

    const error = await screen.findByText(/Insufficient balance/);
    expect(error).toHaveTextContent("Amount: 99.00 XLM");
    expect(error).toHaveTextContent("fees: 0.00001 XLM");
    expect(error).toHaveTextContent("minimum reserve: 1.00 XLM");
    expect(error).toHaveTextContent("Total needed: 100.00001 XLM");
    expect(error).toHaveTextContent("available: 100.0000099 XLM");
    expect(error).toHaveTextContent("spendable: 98.9999999 XLM");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("accepts a batch that exactly covers amount + reserve + fee", async () => {
    walletBalance = "100.00001";
    render(<NewBatchPage />);
    fillSingleRecipient("99");

    fireEvent.click(submitButton());

    expect(screen.queryByText(/Insufficient balance/)).toBeNull();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });
});
