// SPDX-License-Identifier: MIT

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CopyButton } from "@/components/ui/CopyButton";

describe("CopyButton", () => {
  const writeText = vi.fn<(text: string) => Promise<void>>();

  beforeEach(() => {
    vi.useFakeTimers();
    writeText.mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps Copied state for the full delay after a second quick copy", async () => {
    render(<CopyButton value="GABC123" label="Copy address" />);

    const button = screen.getByRole("button", { name: /copy address/i });

    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(button).toHaveTextContent("Copied");

    await act(async () => {
      vi.advanceTimersByTime(1500);
    });
    expect(button).toHaveTextContent("Copied");

    // Second copy should reset the 2000ms countdown
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });
    expect(button).toHaveTextContent("Copied");

    // 1000ms later (2500ms after first copy, 1000ms after second), still Copied
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(button).toHaveTextContent("Copied");

    // After the remaining 1000ms (2000ms after second copy), it resets
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(button).toHaveTextContent("Copy address");
  });

  it("clears pending reset timer on unmount", async () => {
    const { unmount } = render(<CopyButton value="GABC123" label="Copy address" />);

    const button = screen.getByRole("button", { name: /copy address/i });
    await act(async () => {
      fireEvent.click(button);
      await Promise.resolve();
    });

    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
