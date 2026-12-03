// SPDX-License-Identifier: MIT

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BatchConfirmDialog } from "@/components/BatchConfirmDialog";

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

  describe("recipient address copy-to-clipboard tooltip", () => {
    const originalClipboard = navigator.clipboard;

    afterEach(() => {
      vi.useRealTimers();
      Object.defineProperty(navigator, "clipboard", {
        value: originalClipboard,
        configurable: true,
        writable: true,
      });
    });

    it("copies full recipient address, shows 'Copied!' tooltip with aria-live feedback, and hides after 2 seconds", async () => {
      vi.useFakeTimers();
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
        writable: true,
      });

      const addrA = "G" + "A".repeat(55);
      const addrB = "G" + "B".repeat(55);
      render(
        <BatchConfirmDialog
          {...baseProps}
          recipients={[
            { address: addrA, amount: "10" },
            { address: addrB, amount: "20" },
          ]}
        />
      );

      await act(async () => {
        fireEvent.click(screen.getByTestId("copy-recipient-address-0"));
      });

      expect(writeText).toHaveBeenCalledTimes(1);
      expect(writeText).toHaveBeenCalledWith(addrA);
      expect(screen.getByTestId("copy-tooltip-0")).toHaveTextContent("Copied!");
      expect(screen.queryByTestId("copy-tooltip-1")).toBeNull();
      expect(screen.getByTestId("copy-live-region")).toHaveAttribute("aria-live", "polite");
      expect(screen.getByTestId("copy-live-region").textContent).toContain("Copied address");

      act(() => {
        vi.advanceTimersByTime(1999);
      });
      expect(screen.getByTestId("copy-tooltip-0")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(screen.queryByTestId("copy-tooltip-0")).toBeNull();
    });

    it("resets timer and moves tooltip when clicking another recipient before 2 seconds", async () => {
      vi.useFakeTimers();
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
        writable: true,
      });

      const addrA = "G" + "A".repeat(55);
      const addrB = "G" + "B".repeat(55);
      render(
        <BatchConfirmDialog
          {...baseProps}
          recipients={[
            { address: addrA, amount: "10" },
            { address: addrB, amount: "20" },
          ]}
        />
      );

      await act(async () => {
        fireEvent.click(screen.getByTestId("copy-recipient-address-0"));
      });
      act(() => {
        vi.advanceTimersByTime(1500);
      });

      await act(async () => {
        fireEvent.click(screen.getByTestId("copy-recipient-address-1"));
      });

      expect(writeText).toHaveBeenNthCalledWith(2, addrB);
      expect(screen.queryByTestId("copy-tooltip-0")).toBeNull();
      expect(screen.getByTestId("copy-tooltip-1")).toHaveTextContent("Copied!");

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByTestId("copy-tooltip-1")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(screen.queryByTestId("copy-tooltip-1")).toBeNull();
    });

    it("handles clipboard permission denial gracefully without showing 'Copied!'", async () => {
      const writeText = vi.fn().mockRejectedValue(new DOMException("Permission denied", "NotAllowedError"));
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText },
        configurable: true,
        writable: true,
      });

      const addrA = "G" + "A".repeat(55);
      render(
        <BatchConfirmDialog
          {...baseProps}
          recipients={[{ address: addrA, amount: "10" }]}
        />
      );

      await act(async () => {
        fireEvent.click(screen.getByTestId("copy-recipient-address-0"));
      });

      expect(writeText).toHaveBeenCalledWith(addrA);
      expect(screen.queryByText("Copied!")).toBeNull();
      expect(screen.getByTestId("copy-live-region").textContent).toContain("Failed to copy address");
    });

    it("handles missing navigator.clipboard gracefully", async () => {
      Object.defineProperty(navigator, "clipboard", {
        value: undefined,
        configurable: true,
        writable: true,
      });

      const addrA = "G" + "A".repeat(55);
      render(
        <BatchConfirmDialog
          {...baseProps}
          recipients={[{ address: addrA, amount: "10" }]}
        />
      );

      await act(async () => {
        fireEvent.click(screen.getByTestId("copy-recipient-address-0"));
      });

      expect(screen.queryByText("Copied!")).toBeNull();
      expect(screen.getByTestId("copy-live-region").textContent).toContain("Failed to copy address");
    });
  });
});
