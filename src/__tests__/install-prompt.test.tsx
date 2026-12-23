// SPDX-License-Identifier: MIT

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { InstallPrompt } from "@/components/InstallPrompt";

function mockMatchMedia(standalone = false) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === "(display-mode: standalone)" ? standalone : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function createBeforeInstallPromptEvent(
  outcome: "accepted" | "dismissed" = "accepted"
) {
  const prompt = vi.fn().mockResolvedValue(undefined);
  const event = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
  };
  Object.defineProperty(event, "prompt", { value: prompt });
  Object.defineProperty(event, "userChoice", {
    value: Promise.resolve({ outcome }),
  });
  return { event, prompt };
}

describe("InstallPrompt (issue #2274)", () => {
  beforeEach(() => {
    mockMatchMedia(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("appears after beforeinstallprompt and prevents the native mini-infobar", () => {
    const { event } = createBeforeInstallPromptEvent();
    render(<InstallPrompt />);

    expect(screen.queryByText("Install OphirPay")).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByText("Install OphirPay")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Install App" })).toBeInTheDocument();
  });

  it("hides after the user dismisses the prompt", () => {
    const { event } = createBeforeInstallPromptEvent();
    render(<InstallPrompt />);

    act(() => {
      window.dispatchEvent(event);
    });
    expect(screen.getByText("Install OphirPay")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(screen.queryByText("Install OphirPay")).not.toBeInTheDocument();
  });

  it("calls prompt() and hides after accepting the install prompt", async () => {
    const { event, prompt } = createBeforeInstallPromptEvent("accepted");
    render(<InstallPrompt />);

    act(() => {
      window.dispatchEvent(event);
    });
    fireEvent.click(screen.getByRole("button", { name: "Install App" }));

    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByText("Install OphirPay")).not.toBeInTheDocument()
    );
  });

  it("keeps the prompt suppressed after the install choice is dismissed", async () => {
    const { event, prompt } = createBeforeInstallPromptEvent("dismissed");
    render(<InstallPrompt />);

    act(() => {
      window.dispatchEvent(event);
    });
    fireEvent.click(screen.getByRole("button", { name: "Install App" }));

    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByText("Install OphirPay")).not.toBeInTheDocument()
    );

    act(() => {
      window.dispatchEvent(createBeforeInstallPromptEvent().event);
    });
    expect(screen.queryByText("Install OphirPay")).not.toBeInTheDocument();
  });

  it("removes its beforeinstallprompt listener on unmount", () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");

    const { unmount } = render(<InstallPrompt />);
    const listenerCall = addSpy.mock.calls.find(
      ([eventName]) => eventName === "beforeinstallprompt"
    );
    expect(listenerCall).toBeDefined();
    const handler = listenerCall![1];

    unmount();

    expect(removeSpy).toHaveBeenCalledWith("beforeinstallprompt", handler);
  });
});
