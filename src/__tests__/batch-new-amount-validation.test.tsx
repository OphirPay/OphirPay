// SPDX-License-Identifier: MIT
// Tests for exact XLM amount validation on the New Batch page.

import { fireEvent, render, screen, within } from "@testing-library/react";
import type React from "react";
import { describe, expect, it, vi } from "vitest";

import NewBatchPage from "@/app/batches/new/page";

const OTHER_ADDRESS = "G" + "B".repeat(55);
const THIRD_ADDRESS = "G" + "D".repeat(55);
const SELF_ADDRESS = "G" + "C".repeat(55);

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
      balance: "2000000000",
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
  estimateBatchFee: (count: number, baseFee = 100) => String(count * baseFee),
  estimateTransactionFee: vi.fn().mockResolvedValue({
    recommendedFee: "100",
    basis: "test",
    stale: false,
  }),
}));

function fillRecipient(index: number, address: string, amount: string) {
  fireEvent.change(
    screen.getAllByPlaceholderText("G... destination address")[index],
    { target: { value: address } }
  );
  fireEvent.change(screen.getAllByPlaceholderText("0.00")[index], {
    target: { value: amount },
  });
}

function submitBatch() {
  fireEvent.click(
    screen.getByRole("button", { name: /send batch payment/i })
  );
}

describe("NewBatchPage amount validation", () => {
  it.each(["1e3", "12abc"])(
    "rejects the unsupported amount format %s",
    (amount) => {
      render(<NewBatchPage />);
      fillRecipient(0, OTHER_ADDRESS, amount);
      submitBatch();

      expect(
        screen.getByText(/Recipient #1: please enter a valid amount/i)
      ).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    }
  );

  it("rejects amounts with more than 7 decimal places with a specific message", () => {
    render(<NewBatchPage />);
    fillRecipient(0, OTHER_ADDRESS, "0.12345678");
    submitBatch();

    expect(
      screen.getByText(/Recipient #1: amount can have at most 7 decimal places/i)
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("rejects zero amounts", () => {
    render(<NewBatchPage />);
    fillRecipient(0, OTHER_ADDRESS, "0");
    submitBatch();

    expect(
      screen.getByText(/Recipient #1: amount must be greater than 0/i)
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("displays an exact stroop total above 2^53", async () => {
    render(<NewBatchPage />);
    fillRecipient(0, OTHER_ADDRESS, "900719925.4740992");
    fireEvent.click(screen.getByRole("button", { name: /add recipient/i }));
    fillRecipient(1, THIRD_ADDRESS, "0.0000001");

    expect(screen.getByTestId("batch-total")).toHaveTextContent(
      "900719925.4740993 XLM"
    );

    submitBatch();
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("900719925.4740993 XLM")
    ).toBeInTheDocument();
  });
});
