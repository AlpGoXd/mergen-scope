// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SpectreResultsDialogView } from "../../src/components/spectre/SpectreImportDialog.tsx";
import type { SpectreImportSession } from "../../src/stores/spectre-import-store.tsx";
import type { SpectreAnalysisEntry, SpectreAnalysisInfo, SpectreFolderFile } from "../../src/domain/parsers/spectre/index.ts";
import { PSFXL_UNSUPPORTED_REASON, UNSUPPORTED_SWEEP_REASON } from "../../src/domain/parsers/spectre/index.ts";

afterEach(() => {
  cleanup();
});

const dummyFile: SpectreFolderFile = {
  name: "sim.ac",
  relativePath: "sim.ac",
  size: 1024,
  readHead: async () => new ArrayBuffer(0),
  readAll: async () => new ArrayBuffer(0),
};

function makeAnalysisInfo(partial: Partial<SpectreAnalysisInfo>): SpectreAnalysisInfo {
  const signals = partial.signals ?? [
    { name: "in", unit: "V", complex: true, supported: true },
    { name: "out", unit: "V", complex: true, supported: true },
    { name: "vdd_rail", unit: "V", complex: true, supported: true },
    { name: "i_load", unit: "A", complex: true, supported: true },
  ];
  return {
    format: "psfbin",
    plotIndex: 0,
    analysisType: "ac",
    analysisName: "myac",
    description: "AC Analysis `myac': freq = (1 Hz -> 1 MHz)",
    sweep: { name: "freq", unit: "Hz", domain: "frequency" },
    pointCount: 101,
    signals,
    selectableCount: signals.filter((s) => s.supported).length,
    hasComplexSignals: signals.some((s) => s.supported && s.complex),
    openable: true,
    warnings: [],
    headerProps: {},
    ...partial,
  };
}

function makeSession(entries: readonly SpectreAnalysisEntry[]): SpectreImportSession {
  return {
    id: 1,
    sourceLabel: "rc-filter",
    folderName: "rc-filter",
    entries,
    warnings: [],
  };
}

describe("SpectreResultsDialogView", () => {
  it("lists disabled analyses with reasons, filters signals with multi-word search, and passes complex Show choice", async () => {
    const acInfo = makeAnalysisInfo({});
    const session = makeSession([
      {
        id: "mydc-dc",
        displayName: "mydc",
        openFileName: "rc-filter/mydc",
        file: dummyFile,
        plotIndex: 0,
        info: makeAnalysisInfo({
          analysisType: "dc",
          analysisName: "mydc",
          sweep: { name: "dc", unit: "V", domain: null },
          openable: false,
          disabledReason: UNSUPPORTED_SWEEP_REASON,
        }),
        analysisType: "dc",
        description: "DC sweep",
        pointCount: 21,
        signalCount: 2,
        openable: false,
        disabledReason: UNSUPPORTED_SWEEP_REASON,
        sweptParams: [],
        largeFileWarning: false,
      },
      {
        id: "mypsfxl",
        displayName: "mytran_xl",
        openFileName: "rc-filter/mytran_xl",
        file: dummyFile,
        plotIndex: 0,
        info: null,
        analysisType: "tran",
        description: "",
        pointCount: null,
        signalCount: null,
        openable: false,
        disabledReason: PSFXL_UNSUPPORTED_REASON,
        sweptParams: [],
        largeFileWarning: false,
      },
      {
        id: "myac-ac",
        displayName: "myac",
        openFileName: "rc-filter/myac",
        file: dummyFile,
        plotIndex: 0,
        info: acInfo,
        analysisType: "ac",
        description: acInfo.description,
        pointCount: 101,
        signalCount: 4,
        openable: true,
        sweptParams: [],
        largeFileWarning: false,
      },
    ]);

    const onClose = vi.fn();
    const onCommit = vi.fn().mockResolvedValue({ ok: true as const });

    render(<SpectreResultsDialogView session={session} onClose={onClose} onCommit={onCommit} />);

    // Disabled analyses show their reasons visibly.
    expect(screen.getByText(UNSUPPORTED_SWEEP_REASON)).toBeTruthy();
    expect(screen.getByText(PSFXL_UNSUPPORTED_REASON)).toBeTruthy();

    // Open is disabled with reason when nothing is selected.
    const openBtn = screen.getByTestId("spectre-open-confirm") as HTMLButtonElement;
    expect(openBtn.disabled).toBe(true);
    expect(screen.getByTestId("spectre-open-blocker").textContent).toContain("Select at least one signal");

    // Multi-word case-insensitive plain-text search.
    const search = screen.getByTestId("spectre-signal-search");
    fireEvent.change(search, { target: { value: "VDD rail" } });
    expect(screen.getByTestId("spectre-signal-match-count").textContent).toContain("1 of 4");
    expect(screen.getByTestId("spectre-signal-row-vdd_rail")).toBeTruthy();
    expect(screen.queryByTestId("spectre-signal-row-out")).toBeNull();

    // Select all shown picks vdd_rail.
    fireEvent.click(screen.getByTestId("spectre-select-all-shown"));
    expect(openBtn.disabled).toBe(false);
    expect(screen.getByTestId("spectre-footer-summary").textContent).toContain("1 signal · 101 pts");

    // Change complex Show choice to "Mag (dB) + Phase" -> 2 traces, 202 pts.
    fireEvent.click(screen.getByRole("radio", { name: "Mag (dB) + Phase" }));
    expect(screen.getByTestId("spectre-footer-summary").textContent).toContain("1 signal (2 traces) · 202 pts");

    // Click Open -> calls onCommit with chosen signal and Show choice.
    fireEvent.click(openBtn);
    await waitFor(() => {
      expect(onCommit).toHaveBeenCalledTimes(1);
    });
    expect(onCommit.mock.calls[0]?.[1]).toEqual(["vdd_rail"]);
    expect(onCommit.mock.calls[0]?.[2]).toBe("mag-db-phase");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("supports keyboard navigation (ArrowDown, Space, Enter) and Esc cancel", async () => {
    const tranInfo = makeAnalysisInfo({
      analysisType: "tran",
      analysisName: "tran1",
      sweep: { name: "time", unit: "s", domain: "time" },
      hasComplexSignals: false,
      signals: [
        { name: "in", unit: "V", complex: false, supported: true },
        { name: "out", unit: "V", complex: false, supported: true },
      ],
    });
    const session = makeSession([{
      id: "tran1",
      displayName: "tran1",
      openFileName: "tran1",
      file: dummyFile,
      plotIndex: 0,
      info: tranInfo,
      analysisType: "tran",
      description: "",
      pointCount: 50,
      signalCount: 2,
      openable: true,
      sweptParams: [],
      largeFileWarning: false,
    }]);

    const onClose = vi.fn();
    const onCommit = vi.fn().mockResolvedValue({ ok: true as const });
    render(<SpectreResultsDialogView session={session} onClose={onClose} onCommit={onCommit} />);

    // Real transient has no complex Show choice.
    expect(screen.queryByTestId("spectre-complex-show")).toBeNull();

    // ArrowDown from search -> focuses signal list; ArrowDown moves to row 1 ("out"); Space selects it; Enter opens.
    const search = screen.getByTestId("spectre-signal-search");
    fireEvent.keyDown(search, { key: "ArrowDown" });
    const list = screen.getByTestId("spectre-signal-list");
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: " " });
    expect(screen.getByTestId("spectre-footer-summary").textContent).toContain("1 signal · 50 pts");

    fireEvent.keyDown(list, { key: "Enter" });
    await waitFor(() => {
      expect(onCommit).toHaveBeenCalledTimes(1);
    });
    expect(onCommit.mock.calls[0]?.[1]).toEqual(["out"]);

    // Esc cancels.
    fireEvent.keyDown(screen.getByTestId("spectre-import-dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("caps rendered rows for thousands of signals and selects past 64 signals with a warning", () => {
    const manySignals = Array.from({ length: 2_500 }, (_, i) => ({
      name: `net_${i}`,
      unit: "V",
      complex: false,
      supported: true,
    }));
    const info = makeAnalysisInfo({
      analysisType: "tran",
      analysisName: "big_tran",
      sweep: { name: "time", unit: "s", domain: "time" },
      pointCount: 100_000,
      signals: manySignals,
      hasComplexSignals: false,
    });
    const session = makeSession([{
      id: "big_tran",
      displayName: "big_tran",
      openFileName: "big_tran",
      file: dummyFile,
      plotIndex: 0,
      info,
      analysisType: "tran",
      description: "",
      pointCount: 100_000,
      signalCount: 2_500,
      openable: true,
      sweptParams: [],
      largeFileWarning: false,
    }]);

    render(<SpectreResultsDialogView session={session} onClose={() => {}} onCommit={async () => ({ ok: true })} />);

    // Renders at most 200 rows and states how many more match.
    const list = screen.getByTestId("spectre-signal-list");
    expect(list.querySelectorAll('[role="option"]').length).toBe(200);
    expect(screen.getByTestId("spectre-signal-cap").textContent).toContain("2,300 more match");

    // Select all shown takes all 200 shown signals and warns (200 * 100k = 20M pts).
    fireEvent.click(screen.getByTestId("spectre-select-all-shown"));
    expect(screen.getByTestId("spectre-footer-summary").textContent).toContain("200 signals");
    expect(screen.getByText(/More than 64 signals selected/)).toBeTruthy();
    expect((screen.getByTestId("spectre-open-confirm") as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId("spectre-budget-warning")).toBeTruthy();
  });
});
