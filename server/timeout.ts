export class PaseoTimeout extends Error {
  constructor() {
    super("timeout");
    this.name = "PaseoTimeout";
  }
}

/** Race a call against a timer so a hung daemon or process cannot hold a handler. */
export function withTimeout<T>(call: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PaseoTimeout()), ms);
  });
  // Suppress unhandled rejection if `call` rejects after the timeout wins the race
  // (e.g. a caller-scoped Paseo client disposed when an RPC handler returns).
  call.catch(() => {});
  return Promise.race([call, limit]).finally(() => clearTimeout(timer));
}

/** Plain text for the screen: one line, no control characters, cut on code points. */
export function clip(text: unknown, max = 120): string | null {
  if (typeof text !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!flat) return null;
  const points = Array.from(flat);
  return points.length > max ? points.slice(0, max - 1).join("") + "…" : flat;
}

/** Seconds since epoch from an ISO string, epoch s or epoch ms; null when unusable. */
export function toEpoch(value: unknown): number | null {
  let n: number;
  if (typeof value === "number") n = value;
  else if (typeof value === "string") n = Date.parse(value) / 1000;
  else return null;
  if (!Number.isFinite(n)) return null;
  return n > 1e12 ? n / 1000 : n;
}
