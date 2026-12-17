// SPDX-License-Identifier: MIT

import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppShell } from "@/components/AppShell";

const mocks = vi.hoisted(() => ({
  pathname: "/",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
}));

vi.mock("@/components/Sidebar", () => ({
  Sidebar: () => <aside data-testid="sidebar" />,
}));
vi.mock("@/components/Header", () => ({
  Header: () => <header data-testid="header" />,
}));
vi.mock("@/components/InstallPrompt", () => ({
  InstallPrompt: () => <div data-testid="install-prompt" />,
}));
vi.mock("@/components/NetworkStatusBanner", () => ({
  NetworkStatusBanner: () => <div data-testid="network-status-banner" />,
}));
vi.mock("@/components/OfflineBanner", () => ({
  OfflineBanner: () => <div data-testid="offline-banner" />,
}));
vi.mock("@/components/QueryProvider", () => ({
  QueryProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/ui/Toast", () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/hooks/useMultiWallet", () => ({
  MultiWalletProvider: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));
vi.mock("@/hooks/useTheme", () => ({
  ThemeProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/lib/sentry", () => ({
  captureError: vi.fn(),
}));

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <button type="button" onClick={() => setCount((value) => value + 1)}>
      Count: {count}
    </button>
  );
}

function RouteContent({ shouldExplode }: { shouldExplode: boolean }) {
  if (shouldExplode) throw new Error("Route exploded");
  return <div data-testid="route-content">Route recovered</div>;
}

describe("AppShell (issue #2274)", () => {
  beforeEach(() => {
    mocks.pathname = "/";
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders the Sidebar, Header, shell chrome and page children", () => {
    render(
      <AppShell>
        <div data-testid="page-content">Treasury dashboard</div>
      </AppShell>
    );

    expect(screen.getByTestId("sidebar")).toBeInTheDocument();
    expect(screen.getByTestId("header")).toBeInTheDocument();
    expect(screen.getByTestId("install-prompt")).toBeInTheDocument();
    expect(screen.getByTestId("network-status-banner")).toBeInTheDocument();
    expect(screen.getByTestId("offline-banner")).toBeInTheDocument();
    expect(screen.getByTestId("page-content")).toHaveTextContent(
      "Treasury dashboard"
    );
    expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
  });

  it("remounts the ErrorBoundary subtree when the pathname changes", () => {
    const { rerender } = render(
      <AppShell>
        <Counter />
      </AppShell>
    );

    fireEvent.click(screen.getByRole("button", { name: "Count: 0" }));
    expect(screen.getByRole("button", { name: "Count: 1" })).toBeInTheDocument();

    mocks.pathname = "/payments";
    rerender(
      <AppShell>
        <Counter />
      </AppShell>
    );

    expect(screen.getByRole("button", { name: "Count: 0" })).toBeInTheDocument();
  });

  it("clears a route error state when navigation changes the pathname", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const { rerender } = render(
      <AppShell>
        <RouteContent shouldExplode />
      </AppShell>
    );

    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByTestId("sidebar")).toBeInTheDocument();
    expect(screen.getByTestId("header")).toBeInTheDocument();

    mocks.pathname = "/dashboard";
    rerender(
      <AppShell>
        <RouteContent shouldExplode={false} />
      </AppShell>
    );

    expect(screen.getByTestId("route-content")).toHaveTextContent(
      "Route recovered"
    );
    expect(screen.queryByText("Something went wrong")).not.toBeInTheDocument();
    expect(consoleError).toHaveBeenCalled();
  });
});
