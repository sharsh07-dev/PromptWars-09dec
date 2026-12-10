import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DataFreshnessBadge } from "../components/DataFreshnessBadge";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { en } from "../i18n/en";
import { hi } from "../i18n/hi";
import { mr } from "../i18n/mr";
import { translate } from "../i18n";
import { useAppStore } from "../store/useAppStore";

afterEach(() => {
  useAppStore.getState().setLanguage("en");
  cleanup();
});

describe("ErrorBoundary crash recovery", () => {
  it("catches panel render errors and recovers via Retry View or resetKey change", () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    let shouldThrow = true;

    function Bomb() {
      if (shouldThrow) {
        throw new Error("Simulated chart render crash");
      }
      return <p>Healthy Panel Content</p>;
    }

    const { rerender } = render(
      <ErrorBoundary resetKey="tab-a">
        <Bomb />
      </ErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("Workspace View Recovered From Error")).toBeTruthy();
    expect(screen.getByText("Simulated chart render crash")).toBeTruthy();

    // Verify manual Retry View recovery once error clears
    shouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: /Retry View/i }));
    expect(screen.getByText("Healthy Panel Content")).toBeTruthy();

    // Verify automatic recovery on resetKey tab switch
    shouldThrow = true;
    rerender(
      <ErrorBoundary resetKey="tab-b">
        <Bomb />
      </ErrorBoundary>,
    );
    expect(screen.getByRole("alert")).toBeTruthy();

    shouldThrow = false;
    rerender(
      <ErrorBoundary resetKey="tab-c">
        <Bomb />
      </ErrorBoundary>,
    );
    expect(screen.getByText("Healthy Panel Content")).toBeTruthy();
    consoleErr.mockRestore();
  });
});

describe("DataFreshnessBadge provider & staleness states", () => {
  it("renders distinct badges for available, delayed, stale, and unavailable feeds", () => {
    const { rerender } = render(
      <DataFreshnessBadge
        status="available"
        provider="NSE_MCP"
        delaySeconds={45}
        freshnessLabel="Near real-time quote"
      />,
    );
    expect(screen.getByText("Live / Recent")).toBeTruthy();
    expect(screen.getByText("Source: NSE_MCP")).toBeTruthy();
    expect(screen.getByText("Delay: 45s")).toBeTruthy();

    rerender(
      <DataFreshnessBadge
        status="delayed"
        provider="NSE_MCP"
        delaySeconds={300}
        freshnessLabel="Approximately 5m delayed"
      />,
    );
    expect(screen.getByText("Delayed Feed")).toBeTruthy();
    expect(screen.getByText("Delay: 5m")).toBeTruthy();

    rerender(
      <DataFreshnessBadge
        status="stale"
        provider="NSE_MCP"
        delaySeconds={1800}
        freshnessLabel="Exchange feed exceeded staleness threshold"
      />,
    );
    expect(screen.getByText("Stale Data")).toBeTruthy();
    expect(screen.getByText("Delay: 30m")).toBeTruthy();

    rerender(
      <DataFreshnessBadge
        status="unavailable"
        provider="NSE_MCP"
        freshnessLabel="Live NSE feed unreachable"
      />,
    );
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(screen.getByText("Live NSE feed unreachable")).toBeTruthy();
  });
});

describe("Multilingual EN/HI/MR localization", () => {
  it("keeps full key parity across English, Hindi, and Marathi and switches components cleanly", () => {
    const enKeys = Object.keys(en).sort();
    expect(Object.keys(hi).sort()).toEqual(enKeys);
    expect(Object.keys(mr).sort()).toEqual(enKeys);
    expect(translate("hi", "freshness.delayPrefix", { delay: "5m" })).toBe("विलंब: 5m");
    expect(translate("mr", "freshness.delayPrefix", { delay: "5m" })).toBe("विलंब: 5m");

    const { rerender } = render(
      <DataFreshnessBadge status="available" provider="NSE_MCP" delaySeconds={30} />,
    );
    expect(screen.getByText("Live / Recent")).toBeTruthy();

    useAppStore.getState().setLanguage("hi");
    rerender(<DataFreshnessBadge status="available" provider="NSE_MCP" delaySeconds={30} />);
    expect(document.documentElement.lang).toBe("hi");
    expect(screen.getByText("लाइव / ताज़ा")).toBeTruthy();

    useAppStore.getState().setLanguage("mr");
    rerender(<DataFreshnessBadge status="available" provider="NSE_MCP" delaySeconds={30} />);
    expect(document.documentElement.lang).toBe("mr");
    expect(screen.getByText("थेट / ताजे")).toBeTruthy();
  });
});
