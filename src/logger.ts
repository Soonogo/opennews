// OpenNews - Debug-gated Logger

let debugMode = false;

export function setDebugMode(enabled: boolean) {
  debugMode = enabled;
}

export function isDebugMode(): boolean {
  return debugMode;
}

export const logger = {
  debug(...args: any[]) {
    if (debugMode) console.log("[DEBUG]", ...args);
  },
  info(...args: any[]) {
    if (debugMode) console.log("[INFO]", ...args);
  },
  warn(...args: any[]) {
    if (debugMode) console.warn("[WARN]", ...args);
  },
  error(...args: any[]) {
    // Errors always print regardless of debug mode
    console.error("[ERROR]", ...args);
  },
};
