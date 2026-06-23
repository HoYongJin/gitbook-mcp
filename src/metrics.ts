/**
 * Minimal in-process metrics — no external dependency. A single process-global
 * registry, scraped via `GET /metrics` on the HTTP transport in Prometheus text
 * exposition format. Counters are monotonic; gauges can move both ways.
 *
 * Tool/fetch/transport code increments via the exported `metrics` singleton.
 * Tests call `metrics.reset()` in a `beforeEach` to isolate. Label values are
 * only ever fixed identifiers we control (tool names, error kinds, retry
 * reasons), so they need no escaping; we still reject characters that would
 * break the exposition format defensively.
 */

export type MetricLabels = Record<string, string>;

const NAME_RE = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;

function sanitizeLabelValue(value: string): string {
  // Escape backslash, double-quote, and newline per the Prometheus text format.
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

function seriesKey(name: string, labels?: MetricLabels): string {
  if (!labels) return name;
  const keys = Object.keys(labels).sort();
  if (keys.length === 0) return name;
  const inner = keys.map((k) => `${k}="${sanitizeLabelValue(labels[k] ?? "")}"`).join(",");
  return `${name}{${inner}}`;
}

interface Series {
  readonly name: string;
  readonly type: "counter" | "gauge";
  value: number;
}

class Metrics {
  private series = new Map<string, Series>();

  /** Increment a monotonic counter (default by 1). */
  inc(name: string, labels?: MetricLabels, by = 1): void {
    if (!NAME_RE.test(name)) return;
    const key = seriesKey(name, labels);
    const existing = this.series.get(key);
    if (existing) existing.value += by;
    else this.series.set(key, { name, type: "counter", value: by });
  }

  /** Set a gauge to an absolute value. */
  setGauge(name: string, value: number, labels?: MetricLabels): void {
    if (!NAME_RE.test(name)) return;
    const key = seriesKey(name, labels);
    const existing = this.series.get(key);
    if (existing) existing.value = value;
    else this.series.set(key, { name, type: "gauge", value });
  }

  /** Render the registry in Prometheus text exposition format. */
  render(): string {
    // Emit one HELP/TYPE per metric name (not per series), then the series.
    const typesByName = new Map<string, "counter" | "gauge">();
    for (const s of this.series.values()) typesByName.set(s.name, s.type);

    const lines: string[] = [];
    for (const [name, type] of typesByName) {
      lines.push(`# TYPE ${name} ${type}`);
      for (const [key, s] of this.series) {
        if (s.name === name) lines.push(`${key} ${s.value}`);
      }
    }
    return lines.length ? `${lines.join("\n")}\n` : "";
  }

  /** Test seam: clear all series. */
  reset(): void {
    this.series.clear();
  }
}

export const metrics = new Metrics();
export type { Metrics };
