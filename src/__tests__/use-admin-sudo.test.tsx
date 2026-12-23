// SPDX-License-Identifier: MIT

import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useAdminSudo } from "@/hooks/useAdminSudo";
import type { SudoChallengeDetails } from "@/lib/sudo-client";

const mocks = vi.hoisted(() => ({
  getActiveWalletConnector: vi.fn(),
}));

vi.mock("@/lib/wallets", () => ({
  getActiveWalletConnector: mocks.getActiveWalletConnector,
}));

const CHALLENGE: SudoChallengeDetails = {
  challenge: "sudo-challenge-123",
  message: "OphirPay sudo verification: 123",
  expiresInSeconds: 300,
};

function renderSudoWithModal() {
  const hook = renderHook(() => useAdminSudo());
  const modal = render(<>{hook.result.current.modal}</>);
  const syncModal = () => modal.rerender(<>{hook.result.current.modal}</>);
  return { ...hook, syncModal };
}

describe("useAdminSudo (issue #2273)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens the re-auth modal and resolves true when the user confirms", async () => {
    const { result, syncModal } = renderSudoWithModal();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.requestReauth(CHALLENGE);
    });
    syncModal();

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Confirm it's you")).toBeInTheDocument();

    let approved: boolean | undefined;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Re-authenticate" }));
      approved = await pending;
    });
    syncModal();

    expect(approved).toBe(true);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the re-auth modal and resolves false when the user cancels", async () => {
    const { result, syncModal } = renderSudoWithModal();

    let pending!: Promise<boolean>;
    act(() => {
      pending = result.current.requestReauth(CHALLENGE);
    });
    syncModal();
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    let approved: boolean | undefined;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      approved = await pending;
    });
    syncModal();

    expect(approved).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("signs a challenge with the active wallet connector", async () => {
    const signMessage = vi.fn().mockResolvedValue("signed-challenge");
    mocks.getActiveWalletConnector.mockReturnValue({ signMessage });

    const { result } = renderHook(() => useAdminSudo());

    await expect(result.current.signMessage(CHALLENGE.message)).resolves.toBe(
      "signed-challenge"
    );
    expect(signMessage).toHaveBeenCalledWith(CHALLENGE.message);
  });

  it("throws a clear error when the active wallet cannot sign messages", async () => {
    mocks.getActiveWalletConnector.mockReturnValue({ id: "ledger" });

    const { result } = renderHook(() => useAdminSudo());

    await expect(result.current.signMessage(CHALLENGE.message)).rejects.toThrow(
      "This wallet cannot sign messages. Reconnect with Freighter, xBull or Albedo to re-authenticate."
    );
  });

  it("throws the same clear error when no wallet connector is active", async () => {
    mocks.getActiveWalletConnector.mockReturnValue(null);

    const { result } = renderHook(() => useAdminSudo());

    await expect(result.current.signMessage(CHALLENGE.message)).rejects.toThrow(
      /cannot sign messages/i
    );
  });
});
