import { describe, it, expect, beforeEach } from "vitest";
import { metrics } from "../src/metrics.js";

describe("metrics", () => {
  beforeEach(() => metrics.reset());

  it("accumulates counters per label set and renders them", () => {
    metrics.inc("gitbook_tool_calls_total", { tool: "gitbook_whoami" });
    metrics.inc("gitbook_tool_calls_total", { tool: "gitbook_whoami" });
    metrics.inc("gitbook_tool_calls_total", { tool: "gitbook_search" });
    const out = metrics.render();
    expect(out).toContain("# TYPE gitbook_tool_calls_total counter");
    expect(out).toContain('gitbook_tool_calls_total{tool="gitbook_whoami"} 2');
    expect(out).toContain('gitbook_tool_calls_total{tool="gitbook_search"} 1');
  });

  it("sets gauges to absolute values", () => {
    metrics.setGauge("gitbook_http_sessions_active", 3);
    metrics.setGauge("gitbook_http_sessions_active", 5);
    const out = metrics.render();
    expect(out).toContain("# TYPE gitbook_http_sessions_active gauge");
    expect(out).toContain("gitbook_http_sessions_active 5");
  });

  it("drops invalid metric names and escapes label values", () => {
    metrics.inc("bad name with spaces");
    metrics.inc("q_total", { k: 'has"quote' });
    metrics.inc("nl_total", { k: "line1\nline2" });
    const out = metrics.render();
    expect(out).not.toContain("bad name");
    expect(out).toContain('q_total{k="has\\"quote"} 1');
    expect(out).toContain('nl_total{k="line1\\nline2"} 1');
  });

  it("renders empty when no series exist", () => {
    expect(metrics.render()).toBe("");
  });
});
