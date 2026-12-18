import type { EnvironmentHealth } from "../types";

type Tone = "healthy" | "degraded" | "checking" | "offline";

function healthTone(health: EnvironmentHealth | null, error: string | null): Tone {
  if (error) return "offline";
  if (!health) return "checking";
  if (health.status === "healthy") return "healthy";
  if (health.status === "degraded") return "degraded";
  return "offline";
}

function healthLabel(health: EnvironmentHealth | null, error: string | null) {
  if (error) return "Offline";
  if (!health) return "Checking";
  if (health.status === "healthy") return "Healthy";
  if (health.status === "degraded") return "Degraded";
  return "Unhealthy";
}

function sandboxLabel(health: EnvironmentHealth | null) {
  if (health?.sandbox === "enabled") return "Sandbox";
  if (health?.sandbox === "disabled") return "Unsandboxed (local)";
  return "Mode ?";
}

function checksLabel(health: EnvironmentHealth | null) {
  if (!health?.checks) return "";
  return Object.entries(health.checks)
    .map(([key, value]) => `${key}: ${value}`)
    .join("\n");
}

interface EnvironmentStatusProps {
  health: EnvironmentHealth | null;
  error: string | null;
  selectedCompiler: string;
  compilerCount: number;
  /** Render nothing while the backend is healthy (the header only flags trouble). */
  onlyWhenUnhealthy?: boolean;
  className?: string;
}

/** Backend health and the active compiler; full details live in the tooltip. */
export function EnvironmentStatus({
  health,
  error,
  selectedCompiler,
  compilerCount,
  onlyWhenUnhealthy = false,
  className = "",
}: EnvironmentStatusProps) {
  const tone = healthTone(health, error);
  if (onlyWhenUnhealthy && tone === "healthy") return null;

  const label = healthLabel(health, error);
  const mode = sandboxLabel(health);
  const compiler = selectedCompiler || (compilerCount > 0 ? `${compilerCount} compilers` : "Compiler ?");
  const title = [
    `Backend: ${label}`,
    `Execution: ${mode}`,
    selectedCompiler ? `Compiler: ${selectedCompiler}` : `Compilers: ${compilerCount || "unknown"}`,
    health?.version ? `Version: ${health.version}` : "",
    error ? `Error: ${error}` : "",
    checksLabel(health),
  ].filter(Boolean).join("\n");

  return (
    <div
      className={`environment-status ${tone}${className ? ` ${className}` : ""}`}
      title={title}
      role="status"
      aria-label={`Environment ${label}`}
    >
      <span className="environment-status-dot" />
      {tone !== "healthy" && <span className="environment-status-main">{label}</span>}
      <span className="environment-status-compiler">{compiler}</span>
    </div>
  );
}
