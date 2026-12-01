// SPDX-License-Identifier: MIT

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BatchConfirmDialog } from "@/components/BatchConfirmDialog";
import { shortenAddress } from "@/lib/utils";

const baseProps = {
  open: true,
  onConfirm: vi.fn(),
  onCancel: vi.fn(),
  totalAmount: 25.5,
  estimatedFee: "600",
};

describe("BatchConfirmDialog", () => {
  it("traps focus in both directions and restores the previous focus", () => {
    const page = (open: boolean) => (
      <>
        <button>Review batch</button>
        <button>Outside dialog</button>
        <BatchConfirmDialog {...baseProps} open={open} recipients={[]} />
      </>
    );
    const { rerender } = render(page(false));
    const trigger = screen.getByRole("button", { name: "Review batch" });
    trigger.focus();
    rerender(page(true));

    const close = screen.getByRole("button", { name: "Close dialog" });
    const confirm = screen.getByRole("button", { name: "Confirm & Sign" });
    confirm.focus();
    fireEvent.keyDown(confirm, { key: "Tab" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(confirm).toHaveFocus();

    const dialog = screen.getByRole("dialog");
    screen.getByRole("button", { name: "Outside dialog" }).focus();
    expect(dialog.contains(document.activeElement)).toBe(true);

    rerender(page(false));
    expect(trigger).toHaveFocus();
  });

  it("renders nothing when closed", () => {
    render(
      <BatchConfirmDialog
        {...baseProps}
        open={false}
        recipients={[{ address: "G" + "A".repeat(55), amount: "10" }]}
      />
    );
    expect(screen.queryByText("Confirm Batch Payment")).toBeNull();
  });

  it("renders title and summary when open", () => {
    render(
      <BatchConfirmDialog
        {...baseProps}
        recipients={[
          { address: "G" + "A".repeat(55), amount: "10" },
          { address: "G" + "B".repeat(55), amount: "15.5" },
        ]}
      />
    );
    expect(screen.getByText("Confirm Batch Payment")).toBeDefined();
    expect(screen.getByText("2")).toBeDefined();
    expect(screen.getByText("Total Amount")).toBeDefined();
    expect(screen.getByText("25.50 XLM")).toBeDefined();
  });

  it("displays per-recipient amounts for top N recipients", () => {
    render(
      <BatchConfirmDialog
        {...baseProps}
        recipients={[
          { address: "G" + "A".repeat(55), amount: "10" },
          { address: "G" + "B".repeat(55), amount: "15.5" },
        ]}
      />
    );
    expect(screen.getByText("10.00 XLM")).toBeDefined();
    expect(screen.getByText("15.50 XLM")).toBeDefined();
  });

  it("shows '…and X more' when recipients exceed MAX_VISIBLE (5)", () => {
    const recipients = Array.from({ length: 8 }, (_, i) => ({
      address: `G${String.fromCharCode(65 + i).repeat(55)}`,
      amount: `${i + 1}`,
    }));

    render(<BatchConfirmDialog {...baseProps} recipients={recipients} />);
    expect(screen.getByText("…and 3 more")).toBeDefined();
  });

  it("does not show '…and X more' when recipients are 5 or fewer", () => {
    const recipients = Array.from({ length: 5 }, (_, i) => ({
      address: `G${String.fromCharCode(65 + i).repeat(55)}`,
      amount: `${i + 1}`,
    }));

    render(<BatchConfirmDialog {...baseProps} recipients={recipients} />);
    expect(screen.queryByText(/…and/)).toBeNull();
  });

  it("calls onConfirm when Confirm & Sign is clicked", () => {
    const onConfirm = vi.fn();
    render(
      <BatchConfirmDialog
        {...baseProps}
        onConfirm={onConfirm}
        recipients={[{ address: "G" + "A".repeat(55), amount: "10" }]}
      />
    );
    fireEvent.click(screen.getByTestId("batch-confirm-send"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("calls onCancel when Back is clicked", () => {
    const onCancel = vi.fn();
    render(
      <BatchConfirmDialog
        {...baseProps}
        onCancel={onCancel}
        recipients={[{ address: "G" + "A".repeat(55), amount: "10" }]}
      />
    );
    fireEvent.click(screen.getByText("Back"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("shows estimated fee", () => {
    render(
      <BatchConfirmDialog
        {...baseProps}
        estimatedFee="700"
        recipients={[{ address: "G" + "A".repeat(55), amount: "10" }]}
      />
    );
    expect(screen.getByText("Estimated Fee")).toBeDefined();
    expect(screen.getByText("0.00007 XLM")).toBeDefined();
  });

  it("renders gas fee estimation spinner while simulating and disables submit", () => {
    render(
      <BatchConfirmDialog
        {...baseProps}
        isSimulating={true}
        recipients={[{ address: "G" + "A".repeat(55), amount: "10" }]}
      />
    );
    expect(screen.getByTestId("gas-simulation-spinner")).toBeDefined();
    expect(screen.getByText("Estimating gas...")).toBeDefined();
    const submitBtn = screen.getByTestId("batch-confirm-send");
    expect(submitBtn).toBeDisabled();
    expect(submitBtn).toHaveTextContent("Simulating...");
  });

  it("displays estimated fee and enables submit once simulation resolves", () => {
    render(
      <BatchConfirmDialog
        {...baseProps}
        isSimulating={false}
        recipients={[{ address: "G" + "A".repeat(55), amount: "10" }]}
      />
    );
    expect(screen.queryByTestId("gas-simulation-spinner")).toBeNull();
    const submitBtn = screen.getByTestId("batch-confirm-send");
    expect(submitBtn).not.toBeDisabled();
    expect(submitBtn).toHaveTextContent("Confirm & Sign");
  });
  describe("copy-to-clipboard feedback on recipient addresses", () => {
    const ADDRESS_A = "G" + "A".repeat(55);
    const ADDRESS_B = "G" + "B".repeat(55);

    const recipients = [
      { address: ADDRESS_A, amount: "10" },
      { address: ADDRESS_B, amount: "15.5" },
    ];

    /** Installs a fresh clipboard mock and returns the writeText spy. */
    const installClipboard = (impl: (text: string) => Promise<void> = () => Promise.resolve()) => {
      const writeText = vi.fn(impl);
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        writable: true,
        value: { writeText },
      });
      return writeText;
    };

    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      // Drop the mock so a later suite sees the jsdom default again.
      Reflect.deleteProperty(navigator, "clipboard");
    });

    it("writes the full address to the clipboard when it is clicked", async () => {
      const writeText = installClipboard();
      render(<BatchConfirmDialog {...baseProps} recipients={recipients} />);

      fireEvent.click(screen.getByTestId("batch-recipient-address-1"));

      await waitFor(() => expect(writeText).toHaveBeenCalledWith(ADDRESS_B));
      expect(writeText).toHaveBeenCalledTimes(1);
    });

    it("shows a 'Copied!' pill for the clicked row and fades it after 2 seconds", async () => {
      installClipboard();
      vi.useFakeTimers({ shouldAdvanceTime: true });
      render(<BatchConfirmDialog {...baseProps} recipients={recipients} />);

      expect(screen.queryByText("Copied!")).toBeNull();

      fireEvent.click(screen.getByTestId("batch-recipient-address-0"));

      // Flush the clipboard promise and the state update it schedules. A
      // `waitFor` here would let wall-clock time leak into the fake clock and
      // expire the 2s timer before the assertion.
      await act(async () => {
        await Promise.resolve();
      });

      expect(screen.getByTestId("batch-recipient-copied-0")).toHaveTextContent("Copied!");
      // The confirmation belongs to the row that was clicked, not the others.
      expect(screen.queryByTestId("batch-recipient-copied-1")).toBeNull();

      act(() => {
        vi.advanceTimersByTime(1999);
      });
      expect(screen.getByTestId("batch-recipient-copied-0")).toBeDefined();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.queryByText("Copied!")).toBeNull();
    });

    it("moves the confirmation to the newest address when a second one is copied", async () => {
      installClipboard();
      vi.useFakeTimers({ shouldAdvanceTime: true });
      render(<BatchConfirmDialog {...baseProps} recipients={recipients} />);

      fireEvent.click(screen.getByTestId("batch-recipient-address-0"));
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByTestId("batch-recipient-copied-0")).toBeDefined();

      fireEvent.click(screen.getByTestId("batch-recipient-address-1"));
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByTestId("batch-recipient-copied-1")).toBeDefined();
      expect(screen.queryByTestId("batch-recipient-copied-0")).toBeNull();
    });

    it("announces the copy result through a polite live region", async () => {
      installClipboard();
      render(<BatchConfirmDialog {...baseProps} recipients={recipients} />);

      const region = screen.getByTestId("batch-copy-announcement");
      expect(region).toHaveAttribute("aria-live", "polite");
      expect(region).toHaveTextContent("");

      fireEvent.click(screen.getByTestId("batch-recipient-address-0"));
      await waitFor(() => expect(region).toHaveTextContent("Address copied to clipboard"));
    });

    it("fails quietly when the clipboard permission is denied", async () => {
      const writeText = installClipboard(() =>
        Promise.reject(new DOMException("Write permission denied.", "NotAllowedError"))
      );
      render(<BatchConfirmDialog {...baseProps} recipients={recipients} />);

      fireEvent.click(screen.getByTestId("batch-recipient-address-0"));

      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      // No pill, and the announcement explains the failure instead of
      // claiming success.
      expect(screen.queryByText("Copied!")).toBeNull();
      expect(screen.getByTestId("batch-copy-announcement")).toHaveTextContent(
        "Could not copy address: clipboard permission denied"
      );
    });

    it("fails quietly when the Clipboard API is unavailable", async () => {
      Reflect.deleteProperty(navigator, "clipboard");
      render(<BatchConfirmDialog {...baseProps} recipients={recipients} />);

      fireEvent.click(screen.getByTestId("batch-recipient-address-0"));

      await waitFor(() =>
        expect(screen.getByTestId("batch-copy-announcement")).toHaveTextContent(
          "Could not copy address: clipboard unavailable"
        )
      );
      expect(screen.queryByText("Copied!")).toBeNull();
    });

    it("keeps the address button reachable by keyboard with a descriptive name", () => {
      render(<BatchConfirmDialog {...baseProps} recipients={recipients} />);

      const button = screen.getByTestId("batch-recipient-address-1");
      expect(button.tagName).toBe("BUTTON");
      expect(button).toHaveAttribute("type", "button");
      // Screen readers get the full address, not the shortened form.
      expect(button).toHaveAttribute("aria-label", `Copy recipient address 2: ${ADDRESS_B}`);
      expect(button).toHaveTextContent(shortenAddress(ADDRESS_B, 8));
    });
  });
});
