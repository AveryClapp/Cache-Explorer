import { useDismissableDetails } from "../hooks/useDismissableDetails";
import type { ReactNode } from "react";
import type { CacheResult, EnvironmentHealth, Stage } from "../types";
import { EnvironmentStatus } from "./EnvironmentStatus";
import { STAGE_TEXT } from "../constants";
import { isCompareArea, productHref, type ProductArea } from "../utils/productArea";

interface HeaderProps {
  activeProductArea: ProductArea;
  compareArea: ProductArea;
  theme: "dark" | "light";
  diffMode: boolean;
  baselineResult: CacheResult | null;
  result: CacheResult | null;
  isLoading: boolean;
  stage: Stage;
  environmentHealth: EnvironmentHealth | null;
  environmentHealthError: string | null;
  selectedCompiler: string;
  compilerCount: number;
  onToggleTheme: () => void;
  onSetDiffMode: (mode: boolean) => void;
  onSetBaseline: (result: CacheResult) => void;
  onClearBaseline: () => void;
  onOpenAnalyze: () => void;
  onNavigate: (area: ProductArea) => void;
  onExploreHardware: () => void;
  onOpenWorkloads: () => void;
  onPreloadProductArea: (area: ProductArea) => void;
  onRun: () => void;
  onCancel: () => void;
  /** The run setup control, shown beside Run analysis. */
  runSetup?: ReactNode;
}

function MoreMenu({
  links,
  activeProductArea,
  onPreload,
}: {
  links: { area: ProductArea; label: string; open: () => void }[];
  activeProductArea: ProductArea;
  onPreload: (area: ProductArea) => void;
}) {
  const ref = useDismissableDetails();
  const active = links.find((link) => link.area === activeProductArea);

  return (
    <details ref={ref} className="header-more">
      <summary className={`header-nav-item${active ? " active" : ""}`}>
        {active ? active.label : "More"}
        <span className="header-more-caret" aria-hidden="true">▾</span>
      </summary>
      <div className="popover-menu">
        {links.map(({ area, label, open }) => (
          <a
            key={area}
            href={productHref(area)}
            className={`popover-menu-item${activeProductArea === area ? " active" : ""}`}
            aria-current={activeProductArea === area ? "page" : undefined}
            onClick={(event) => {
              event.preventDefault();
              if (ref.current) ref.current.open = false;
              open();
            }}
            onPointerEnter={() => onPreload(area)}
            onFocus={() => onPreload(area)}
          >
            {label}
          </a>
        ))}
      </div>
    </details>
  );
}

/** Baseline actions, tucked behind the caret beside Run analysis. */
function RunMenu({
  result,
  baselineResult,
  diffMode,
  onSetBaseline,
  onSetDiffMode,
  onClearBaseline,
}: {
  result: CacheResult | null;
  baselineResult: CacheResult | null;
  diffMode: boolean;
  onSetBaseline: (result: CacheResult) => void;
  onSetDiffMode: (mode: boolean) => void;
  onClearBaseline: () => void;
}) {
  const ref = useDismissableDetails();
  const act = (action: () => void) => () => {
    if (ref.current) ref.current.open = false;
    action();
  };

  return (
    <details ref={ref} className="run-menu">
      <summary className="btn-primary run-menu-toggle" aria-label="Baseline options" title="Baseline options">
        <span aria-hidden="true">▾</span>
        {baselineResult && <span className="run-menu-dot" aria-hidden="true" />}
      </summary>
      <div className="popover-menu" role="menu">
        <button
          type="button"
          role="menuitem"
          className="popover-menu-item"
          disabled={!result}
          title="Keep this result; later runs can be compared against it"
          onClick={act(() => result && onSetBaseline(result))}
        >
          {baselineResult ? "Replace baseline with this result" : "Set this result as baseline"}
        </button>
        {baselineResult && (
          <>
            <button
              type="button"
              role="menuitem"
              className="popover-menu-item"
              disabled={!result}
              onClick={act(() => onSetDiffMode(!diffMode))}
            >
              {diffMode ? "Stop comparing" : "Compare to baseline"}
            </button>
            <button type="button" role="menuitem" className="popover-menu-item" onClick={act(onClearBaseline)}>
              Clear baseline
            </button>
          </>
        )}
      </div>
    </details>
  );
}

export function Header({
  activeProductArea,
  compareArea,
  theme,
  diffMode,
  baselineResult,
  result,
  isLoading,
  stage,
  environmentHealth,
  environmentHealthError,
  selectedCompiler,
  compilerCount,
  onToggleTheme,
  onSetDiffMode,
  onSetBaseline,
  onClearBaseline,
  onOpenAnalyze,
  onNavigate,
  onExploreHardware,
  onOpenWorkloads,
  onPreloadProductArea,
  onRun,
  onCancel,
  runSetup,
}: HeaderProps) {
  // Compare groups the cross-CPU, code-variant and what-if views; its link
  // returns to whichever of them was used last.
  const productLinks = [
    { area: "analyze" as ProductArea, label: "Analyze", open: onOpenAnalyze, active: activeProductArea === "analyze" },
    { area: compareArea, label: "Compare", open: () => onNavigate(compareArea), active: isCompareArea(activeProductArea) },
    { area: "profiles" as ProductArea, label: "CPU profiles", open: onExploreHardware, active: activeProductArea === "profiles" },
  ];
  const moreLinks = [
    { area: "workloads" as ProductArea, label: "Workloads", open: onOpenWorkloads },
    { area: "binary" as ProductArea, label: "Binary profiles", open: () => onNavigate("binary") },
  ];

  return (
    <header className="header">
      <div className="header-left">
        <div className="logo">
          <div className="logo-mark">
            <div className="logo-layer l3"></div>
            <div className="logo-layer l2"></div>
            <div className="logo-layer l1"></div>
          </div>
          <span className="logo-copy">
            <span className="logo-title-row">
              <span className="logo-title">Hardware Explorer</span>
              <span className="preview-badge">Preview</span>
            </span>
          </span>
        </div>
      </div>

      <nav className="header-nav" aria-label="Product">
        {productLinks.map(({ area, label, open, active }) => (
          <a
            key={label}
            href={productHref(area)}
            className={`header-nav-item${active ? " active" : ""}`}
            onClick={(event) => {
              event.preventDefault();
              open();
            }}
            onPointerEnter={() => onPreloadProductArea(area)}
            onFocus={() => onPreloadProductArea(area)}
            aria-current={active ? "page" : undefined}
          >
            {label}
          </a>
        ))}
        <MoreMenu links={moreLinks} activeProductArea={activeProductArea} onPreload={onPreloadProductArea} />
      </nav>

      <div className="header-center">
        {activeProductArea !== 'binary' &&
        <EnvironmentStatus
          health={environmentHealth}
          error={environmentHealthError}
          selectedCompiler={selectedCompiler}
          compilerCount={compilerCount}
          onlyWhenUnhealthy
        />}
      </div>

      <div className="header-right">
        {activeProductArea === 'analyze' && runSetup}

        {activeProductArea === 'analyze' && diffMode && (
          <button
            type="button"
            className="baseline-chip"
            onClick={() => onSetDiffMode(false)}
            title="Stop comparing with the baseline"
          >
            Comparing to baseline
            <span aria-hidden="true">×</span>
          </button>
        )}

        {activeProductArea === 'analyze' && (isLoading ? (
          <button
            onClick={onCancel}
            className="btn-cancel"
            title="Cancel analysis"
            aria-label="Cancel analysis"
          >
            <span className="btn-spinner" />
            {STAGE_TEXT[stage]}
            <span className="cancel-x">×</span>
          </button>
        ) : (
          <div className="run-split">
            <button onClick={onRun} className="btn-primary">
              Run analysis
            </button>
            <RunMenu
              result={result}
              baselineResult={baselineResult}
              diffMode={diffMode}
              onSetBaseline={onSetBaseline}
              onSetDiffMode={onSetDiffMode}
              onClearBaseline={onClearBaseline}
            />
          </div>
        ))}

        <button
          className="btn-icon"
          onClick={onToggleTheme}
          title={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
          aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} mode`}
        >
          {theme === "dark" ? "☀" : "☾"}
        </button>
      </div>
    </header>
  );
}
