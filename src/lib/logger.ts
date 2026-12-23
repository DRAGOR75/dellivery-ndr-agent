import { maskObjectPII, maskPII, type KnownPII } from "./safety";

type LogLevel = "info" | "warn" | "error";

function emit(level: LogLevel, event: string, data?: Record<string, unknown>, known?: KnownPII) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    event: maskPII(event, known),
    ...(data ? { data: maskObjectPII(data, known) } : {}),
  };
  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
  } else if (level === "warn") {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  info: (event: string, data?: Record<string, unknown>, known?: KnownPII) => emit("info", event, data, known),
  warn: (event: string, data?: Record<string, unknown>, known?: KnownPII) => emit("warn", event, data, known),
  error: (event: string, data?: Record<string, unknown>, known?: KnownPII) => emit("error", event, data, known),
};
