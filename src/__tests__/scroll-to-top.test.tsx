// SPDX-License-Identifier: MIT

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ScrollToTop } from "@/components/ScrollToTop";

function setReducedMotion(matches: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

function scrollTo(y: number) {
  Object.defineProperty(window, "scrollY", { value: y, configurable: true });
  act(() => {
    window.dispatchEvent(new Event("scroll"));
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  scrollTo(0);
});

describe("ScrollToTop", () => {
  it("is not rendered (so not tabbable) while hidden", () => {
    setReducedMotion(false);
    render(<ScrollToTop />);
    expect(screen.queryByRole("button", { name: "Scroll to top" })).toBeNull();
  });

  it("scrolls smoothly after scrolling down", () => {
    setReducedMotion(false);
    const spy = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    render(<ScrollToTop />);
    scrollTo(500);
    fireEvent.click(screen.getByRole("button", { name: "Scroll to top" }));
    expect(spy).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
  });

  it("scrolls instantly with prefers-reduced-motion", () => {
    setReducedMotion(true);
    const spy = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    render(<ScrollToTop />);
    scrollTo(500);
    fireEvent.click(screen.getByRole("button", { name: "Scroll to top" }));
    expect(spy).toHaveBeenCalledWith({ top: 0, behavior: "auto" });
  });
});
