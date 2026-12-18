// SPDX-License-Identifier: MIT

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { usePendingWork } from "@/hooks/usePendingWork";
import {
  resetPendingWork,
  setInFlightTransactions,
  setPendingWork,
  setUnsavedDrafts,
} from "@/lib/session-lifecycle";

describe("usePendingWork (issue #2273)", () => {
  it("starts with an empty pending-work snapshot", () => {
    const { result } = renderHook(() => usePendingWork());

    expect(result.current).toEqual({
      unsavedDrafts: 0,
      inFlightTransactions: 0,
    });
  });

  it("re-renders when pending work is registered and cleared", () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return usePendingWork();
    });

    expect(renders).toBe(1);

    act(() => {
      setUnsavedDrafts(2);
    });

    expect(result.current.unsavedDrafts).toBe(2);
    expect(renders).toBeGreaterThan(1);
    const rendersAfterRegister = renders;

    act(() => {
      setInFlightTransactions(1);
    });

    expect(result.current).toEqual({
      unsavedDrafts: 2,
      inFlightTransactions: 1,
    });

    act(() => {
      resetPendingWork();
    });

    expect(result.current).toEqual({
      unsavedDrafts: 0,
      inFlightTransactions: 0,
    });
    expect(renders).toBeGreaterThan(rendersAfterRegister);
    expect(renders).toBeGreaterThan(2);
  });

  it("reflects partial updates without clearing the other counter", () => {
    const { result } = renderHook(() => usePendingWork());

    act(() => {
      setPendingWork({ unsavedDrafts: 1, inFlightTransactions: 3 });
    });
    expect(result.current).toEqual({
      unsavedDrafts: 1,
      inFlightTransactions: 3,
    });

    act(() => {
      setPendingWork({ unsavedDrafts: 0 });
    });
    expect(result.current).toEqual({
      unsavedDrafts: 0,
      inFlightTransactions: 3,
    });
  });
});
