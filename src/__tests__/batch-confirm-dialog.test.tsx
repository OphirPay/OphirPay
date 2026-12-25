// SPDX-License-Identifier: MIT

import { fireEvent,render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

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
        <button type="button">Review batch</button>
        <button type="button">Outside dialog</button>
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

  describe("recipient address copy-to-clipboard tooltip feedback", () => {
    beforeEach(() => {
      Object.assign(navigator, {
        clipboard: {
          writeText: vi.fn().mockResolvedValue(undefined),
        },
      });
    });

    it("renders a copy button with accessible label for each visible recipient", () => {
      render(
        <BatchConfirmDialog
          {...baseProps}
          recipients={[
            { address: "G" + "A".repeat(55), amount: "10" },
            { address: "G" + "B".repeat(55), amount: "15.5" },
          ]}
        />
      );

      const copyButtons = screen.getAllByRole("button", { name: /copy address/i });
      expect(copyButtons).toHaveLength(2);
      expect(screen.getByTestId("copy-address-button-0")).toBeInTheDocument();
      expect(screen.getByTestId("copy-address-button-1")).toBeInTheDocument();
    });

    it("copies full recipient address to clipboard on click", async () => {
      const fullAddress = "G" + "A".repeat(55);
      render(
        <BatchConfirmDialog
          {...baseProps}
          recipients={[{ address: fullAddress, amount: "10" }]}
        />
      );

      const copyBtn = screen.getByTestId("copy-address-button-0");
      fireEvent.click(copyBtn);

      expect(navigator.clipboard.writeText).toHaveBeenCalledWith(fullAddress);
    });

    it("displays 'Copied!' tooltip feedback and announces to screen readers upon copy", async () => {
      render(
        <BatchConfirmDialog
          {...baseProps}
          recipients={[{ address: "G" + "A".repeat(55), amount: "10" }]}
        />
      );

      const copyBtn = screen.getByTestId("copy-address-button-0");
      fireEvent.click(copyBtn);

      const tooltip = screen.getByTestId("copy-tooltip-0");
      expect(tooltip).toBeInTheDocument();
      expect(tooltip).toHaveTextContent("Copied!");

      const liveRegion = screen.getByRole("status");
      expect(liveRegion).toHaveTextContent("Address copied to clipboard");
    });

    it("shows 'Copy address' tooltip on hover before copy", () => {
      render(
        <BatchConfirmDialog
          {...baseProps}
          recipients={[{ address: "G" + "A".repeat(55), amount: "10" }]}
        />
      );

      const copyBtn = screen.getByTestId("copy-address-button-0");
      fireEvent.mouseEnter(copyBtn);

      const tooltip = screen.getByTestId("copy-tooltip-0");
      expect(tooltip).toBeInTheDocument();
      expect(tooltip).toHaveTextContent("Copy address");

      fireEvent.mouseLeave(copyBtn);
      expect(screen.queryByTestId("copy-tooltip-0")).toBeNull();
    });

    it("isolates copy feedback to the clicked recipient row", () => {
      render(
        <BatchConfirmDialog
          {...baseProps}
          recipients={[
            { address: "G" + "A".repeat(55), amount: "10" },
            { address: "G" + "B".repeat(55), amount: "20" },
          ]}
        />
      );

      const copyBtn1 = screen.getByTestId("copy-address-button-1");
      fireEvent.click(copyBtn1);

      expect(screen.getByTestId("copy-tooltip-1")).toHaveTextContent("Copied!");
      expect(screen.queryByTestId("copy-tooltip-0")).toBeNull();
    });
  });
});
