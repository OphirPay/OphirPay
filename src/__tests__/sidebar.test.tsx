// SPDX-License-Identifier: MIT

import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach,describe, expect, it, vi } from "vitest";

import { Sidebar } from "@/components/Sidebar";

const pathname = vi.hoisted(() => ({ value: "/" }));

vi.mock("next/navigation", () => ({
  usePathname: () => pathname.value,
}));

vi.mock("next/link", () => ({
  default: ({ children, href, onClick, ...props }: { children: ReactNode; href: string; onClick?: () => void }) => (
    <a href={href} onClick={onClick} {...props}>{children}</a>
  ),
}));

describe("Sidebar", () => {
  beforeEach(() => {
    pathname.value = "/";
  });

  it("closes the mobile drawer when the route changes", () => {
    const { rerender } = render(<Sidebar />);
    fireEvent.click(screen.getByRole("button", { name: "Toggle menu" }));
    expect(document.querySelector("aside.lg\\:hidden")?.className).toContain("translate-x-0");

    pathname.value = "/payments";
    rerender(<Sidebar />);

    expect(document.querySelector("aside.lg\\:hidden")?.className).toContain("-translate-x-full");
  });

  it("labels navigation landmarks and keeps the closed mobile drawer inert", () => {
    render(<Sidebar />);

    expect(screen.getAllByRole("navigation", { name: "Primary navigation" })).toHaveLength(2);
    expect(screen.getByRole("complementary", { name: "Desktop sidebar" })).toBeDefined();
    expect(screen.getByRole("complementary", { name: "Mobile sidebar" })).toHaveAttribute("inert");
  });

  it("links to the receive page and the API docs", () => {
    render(<Sidebar />);

    for (const [name, href] of [
      ["Receive", "/receive"],
      ["API Docs", "/docs/api"],
    ]) {
      const links = screen.getAllByRole("link", { name });
      expect(links.length).toBeGreaterThan(0);
      for (const link of links) expect(link).toHaveAttribute("href", href);
    }
  });

  it("marks the receive link as active on /receive", () => {
    pathname.value = "/receive";
    render(<Sidebar />);

    const link = screen.getAllByRole("link", { name: "Receive" })[0];
    expect(link.className).toContain("text-ophir-700");
  });

  it("exposes the mobile navigation state on its menu button", () => {
    render(<Sidebar />);
    const toggle = screen.getByRole("button", { name: "Toggle menu" });

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAttribute("aria-controls", "mobile-navigation");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  it("ignores non-decimal and non-numeric keyboard shortcuts", () => {
    render(<Sidebar />);

    for (const key of ["0x2", "not-a-number"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        ctrlKey: true,
        cancelable: true,
      });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
  });
});
