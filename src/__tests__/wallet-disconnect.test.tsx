// SPDX-License-Identifier: MIT

import {
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import { act,render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { beforeEach,describe, expect, it, vi } from "vitest";

import TreasuryDashboard from "@/app/(dashboard)/page";
import { QueryProvider } from "@/components/QueryProvider";
import { WalletButton } from "@/components/WalletButton";
import { MultiWalletProvider, useWallet } from "@/hooks/useMultiWallet";
import {
  notifySessionRevoked,
  onSessionRevoked,
  setUnsavedDrafts,
} from "@/lib/session-lifecycle";
import { fetchXlmAccountDetails, fetchXlmBalance } from "@/lib/stellar";

// ── Mocks ──────────────────────────────────────────────────────
//
// The connector is hoisted so individual tests can reconfigure its
// methods (e.g. hold a balance fetch or a disconnect open).

const mocks = vi.hoisted(() => {
  const TEST_PUBLIC_KEY =
    "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const connector = {
    id: "freighter",
    name: "Freighter",
    description: "Browser extension wallet for Stellar",
    icon: "🦊",
    isAvailable: () => true,
    connect: vi.fn().mockResolvedValue({
      publicKey: TEST_PUBLIC_KEY,
      network: "TESTNET",
    }),
    disconnect: vi.fn().mockResolvedValue(undefined),
    signTransaction: vi.fn().mockResolvedValue("xdr"),
    signMessage: vi.fn().mockResolvedValue("c2lnbmF0dXJl"),
    getAddress: vi.fn().mockResolvedValue(TEST_PUBLIC_KEY),
    getNetwork: vi.fn().mockResolvedValue("TESTNET"),
    // Not connected on mount — prevents the provider's auto-reconnect
    // effect from connecting before the test drives the UI.
    isConnected: vi.fn().mockResolvedValue(false),
  };
  return { connector, TEST_PUBLIC_KEY };
});

vi.mock("@/lib/wallets", () => ({
  WALLET_REGISTRY: [
    {
      id: "freighter",
      name: "Freighter",
      description: "Browser extension wallet for Stellar",
      icon: "🦊",
      priority: 1,
    },
  ],
  getWalletConnector: () => mocks.connector,
  getAvailableWallets: () => [mocks.connector],
  setActiveWalletId: vi.fn(),
  getActiveWalletId: () => null,
  getActiveWalletConnector: () => mocks.connector,
}));

vi.mock("@/lib/stellar", () => ({
  fetchXlmBalance: vi.fn(),
  fetchXlmAccountDetails: vi.fn(),
  getAccountExplorerUrl: () => "https://stellar.expert/explorer/testnet/account/x",
  XLM_STROOPS: 1e7,
  STELLAR_NETWORK: "TESTNET",
}));

vi.mock("@/lib/contracts", () => ({
  fetchOnChainPayments: vi.fn().mockResolvedValue({ payments: [], total: 0 }),
}));

vi.mock("@/lib/client-auth", () => ({
  establishSession: vi.fn().mockResolvedValue(true),
  revokeSession: vi.fn().mockResolvedValue(undefined),
}));

// ── Harness ────────────────────────────────────────────────────

/** Reads provider-level state so tests can assert it, not just the UI. */
function StateProbe() {
  const { wallet } = useWallet();
  return (
    <div>
      <span data-testid="probe-connected">{String(wallet.connected)}</span>
      <span data-testid="probe-balance">{wallet.balance ?? "null"}</span>
      <span data-testid="probe-publicKey">{wallet.publicKey ?? "null"}</span>
    </div>
  );
}

function renderApp() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MultiWalletProvider>
        <StateProbe />
        <WalletButton />
        <TreasuryDashboard />
      </MultiWalletProvider>
    </QueryClientProvider>
  );
  return { ...utils, queryClient };
}

/** Connect through the real header UI: Connect Wallet → Freighter. */
async function connectFreighter(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /connect wallet/i }));
  await user.click(await screen.findByRole("button", { name: /freighter/i }));
  await screen.findByRole("button", { name: "Disconnect wallet" });
}

// ── Tests ──────────────────────────────────────────────────────

describe("wallet disconnect clears cached balance", () => {
  beforeEach(() => {
    vi.mocked(fetchXlmBalance).mockReset();
    vi.mocked(fetchXlmBalance).mockResolvedValue("123.4500000");
    vi.mocked(fetchXlmAccountDetails).mockReset();
    vi.mocked(fetchXlmAccountDetails).mockResolvedValue({
      balance: "123.4500000",
      subentryCount: 0,
    });
    mocks.connector.connect.mockResolvedValue({
      publicKey: mocks.TEST_PUBLIC_KEY,
      network: "TESTNET",
    });
    mocks.connector.disconnect.mockResolvedValue(undefined);
    mocks.connector.isConnected.mockResolvedValue(false);
  });

  it("renders a placeholder while disconnected", async () => {
    renderApp();

    expect(screen.getByTestId("probe-connected")).toHaveTextContent("false");
    expect(screen.getByTestId("probe-balance")).toHaveTextContent("null");
    // Dashboard stat card shows the connect placeholder once the on-chain
    // query settles (the stats grid is behind a loading skeleton).
    expect(await screen.findByText("Connect wallet")).toBeInTheDocument();
    expect(screen.queryByText("123.45 XLM")).toBeNull();
  });

  it("clears the cached balance across all consumers on disconnect", async () => {
    const user = userEvent.setup();
    renderApp();

    // Connect and wait for the balance to be cached and rendered.
    await connectFreighter(user);
    expect(screen.getByTestId("probe-connected")).toHaveTextContent("true");
    await waitFor(() =>
      expect(screen.getByTestId("probe-balance")).toHaveTextContent("123.4500000"),
    );
    // Header chip + dashboard "Your Accounts" card both render the balance.
    expect((await screen.findAllByText("123.45 XLM")).length).toBeGreaterThanOrEqual(2);

    // Disconnect via the header.
    await user.click(screen.getByRole("button", { name: "Disconnect wallet" }));

    // Provider-level state fully reset (balance/publicKey back to null).
    expect(screen.getByTestId("probe-connected")).toHaveTextContent("false");
    expect(screen.getByTestId("probe-balance")).toHaveTextContent("null");
    expect(screen.getByTestId("probe-publicKey")).toHaveTextContent("null");

    // Dashboard renders the placeholder immediately — no stale balance.
    expect(screen.queryByText("123.45 XLM")).toBeNull();
    expect(await screen.findByText("Connect wallet")).toBeInTheDocument();
  });

  it("does not repopulate the cache when an in-flight balance fetch resolves after disconnect", async () => {
    const user = userEvent.setup();
    renderApp();

    let resolveBalance!: (value: { balance: string; subentryCount: number }) => void;
    vi.mocked(fetchXlmAccountDetails).mockImplementation(
      () =>
        new Promise<{ balance: string; subentryCount: number }>((resolve) => {
          resolveBalance = resolve;
        }),
    );

    // Connect — the balance fetch stays pending.
    await connectFreighter(user);
    expect(screen.getByTestId("probe-connected")).toHaveTextContent("true");
    expect(screen.getByTestId("probe-balance")).toHaveTextContent("null");

    // Disconnect while the fetch is still in flight.
    await user.click(screen.getByRole("button", { name: "Disconnect wallet" }));
    expect(screen.getByTestId("probe-connected")).toHaveTextContent("false");
    expect(screen.getByTestId("probe-balance")).toHaveTextContent("null");

    // The stale response arrives AFTER disconnect — it must be ignored.
    // Flush the continuation deterministically so this assertion can't pass
    // merely because the stale update hasn't committed yet.
    resolveBalance({ balance: "999.9900000", subentryCount: 0 });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByTestId("probe-balance")).toHaveTextContent("null");
    expect(screen.queryByText("999.99 XLM")).toBeNull();
    expect(await screen.findByText("Connect wallet")).toBeInTheDocument();
  });

  it("resets the UI immediately while async disconnect cleanup is still pending", async () => {
    const user = userEvent.setup();
    renderApp();

    await connectFreighter(user);
    await waitFor(() =>
      expect(screen.getByTestId("probe-balance")).toHaveTextContent("123.4500000"),
    );

    // Hold the wallet's disconnect open — the UI must still reset now.
    let resolveDisconnect!: () => void;
    mocks.connector.disconnect.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDisconnect = resolve;
        }),
    );

    await user.click(screen.getByRole("button", { name: "Disconnect wallet" }));

    await waitFor(() =>
      expect(screen.getByTestId("probe-connected")).toHaveTextContent("false"),
    );
    expect(screen.getByTestId("probe-balance")).toHaveTextContent("null");
    expect(screen.getByTestId("probe-publicKey")).toHaveTextContent("null");
    expect(screen.queryByText("123.45 XLM")).toBeNull();
    expect(await screen.findByText("Connect wallet")).toBeInTheDocument();

    // Once cleanup finishes, the balance stays cleared.
    resolveDisconnect();
    await waitFor(() =>
      expect(screen.getByTestId("probe-balance")).toHaveTextContent("null"),
    );
    expect(screen.getByText("Connect wallet")).toBeInTheDocument();
  });

  it("announces session revocation on disconnect so caches can be purged", async () => {
    const user = userEvent.setup();
    renderApp();

    // The QueryProvider (and anything else that must forget account data)
    // subscribes to this event; disconnect must fire it.
    const onRevoked = vi.fn();
    const unsubscribe = onSessionRevoked(onRevoked);
    try {
      await connectFreighter(user);
      await user.click(screen.getByRole("button", { name: "Disconnect wallet" }));
      expect(onRevoked).toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("purges the React Query cache when the session is revoked (issue #1379)", async () => {
    // Mount the app's real QueryProvider so its revocation subscription is live.
    let client: QueryClient | undefined;
    function ClientProbe() {
      const qc = useQueryClient();
      useEffect(() => {
        client = qc;
      }, [qc]);
      return null;
    }

    render(
      <QueryProvider>
        <ClientProbe />
      </QueryProvider>
    );
    await waitFor(() => expect(client).toBeDefined());

    // Seed a per-account cache entry, then revoke the session.
    client!.setQueryData(["account-balance"], { amount: "123.45" });
    expect(client!.getQueryData(["account-balance"])).toEqual({ amount: "123.45" });

    act(() => notifySessionRevoked());

    await waitFor(() =>
      expect(client!.getQueryData(["account-balance"])).toBeUndefined()
    );
  });

  it("warns before discarding unsaved drafts / in-flight work", async () => {
    const user = userEvent.setup();
    renderApp();

    await connectFreighter(user);

    // A form somewhere registered an unsaved draft.
    act(() => setUnsavedDrafts(1));

    await user.click(screen.getByRole("button", { name: "Disconnect wallet" }));

    // Confirmation dialog appears; the session is NOT torn down yet.
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/unsaved draft/i)).toBeInTheDocument();
    expect(screen.getByTestId("probe-connected")).toHaveTextContent("true");

    // "Keep working" dismisses the dialog and keeps the wallet connected.
    await user.click(screen.getByRole("button", { name: "Keep working" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTestId("probe-connected")).toHaveTextContent("true");

    // Confirming disconnects and revokes the session.
    await user.click(screen.getByRole("button", { name: "Disconnect wallet" }));
    await user.click(
      await screen.findByRole("button", { name: "Disconnect anyway" })
    );
    await waitFor(() =>
      expect(screen.getByTestId("probe-connected")).toHaveTextContent("false")
    );
  });
});
