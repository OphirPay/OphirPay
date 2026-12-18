// SPDX-License-Identifier: MIT

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCopyToClipboard } from "@/hooks/useCopyToClipboard";

describe("useCopyToClipboard reset timer", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.assign(navigator, {
      clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps copied for the full delay after a second quick copy", async () => {
    const { result } = renderHook(() => useCopyToClipboard(2000));
    await act(async () => {
      await result.current.copy("a");
    });
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    await act(async () => {
      await result.current.copy("b");
    });
    // 1000ms after the second copy: the first timer would have fired by now.
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.state.copied).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.state.copied).toBe(false);
  });

  it("leaves no timer behind after unmount", async () => {
    const { result, unmount } = renderHook(() => useCopyToClipboard(2000));
    await act(async () => {
      await result.current.copy("a");
    });
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
