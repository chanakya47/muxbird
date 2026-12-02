import { invoke } from "@tauri-apps/api/core";

/** Errors and warnings go to the log file (%LOCALAPPDATA%\Muxbird-data\logs) as well as the console. */
export function logError(source: string, err: unknown, level: "error" | "warn" = "error") {
  const msg = err instanceof Error ? `${err.message}
${err.stack ?? ""}` : typeof err === "string" ? err : JSON.stringify(err);
  (level === "error" ? console.error : console.warn)(`[${source}]`, err);
  invoke("log_write", { level, message: `[${source}] ${msg}` }).catch(() => {});
}

/** A fire-and-forget command: its failure is logged, never an unhandled rejection. */
export function fire(cmd: string, args?: Record<string, unknown>) {
  invoke(cmd, args).catch((e) => logError(cmd, e, "warn"));
}

/** The safety net for everything else: uncaught errors and unhandled promise rejections. */
export function installGlobalHandlers(onProblem: (message: string) => void = () => {}) {
  const problem = (source: string, err: unknown) => {
    logError(source, err);
    try {
      onProblem(err instanceof Error ? err.message : String(err));
    } catch {
      // the banner itself must never cause another error
    }
  };
  window.addEventListener("error", (e) => problem("window", e.error ?? e.message));
  window.addEventListener("unhandledrejection", (e) => problem("promise", e.reason));
}
