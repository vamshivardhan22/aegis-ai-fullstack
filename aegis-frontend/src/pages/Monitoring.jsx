import { useCallback, useEffect, useState } from "react";
import { RefreshCw, ShieldAlert } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import MetricCard from "../components/MetricCard.jsx";
import { useToast } from "../components/Toast.jsx";
import { acknowledgeAlert, getMonitoringSummary } from "../lib/api.js";

export default function Monitoring() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyAlertId, setBusyAlertId] = useState(null);
  const toast = useToast();

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setData(await getMonitoringSummary());
      setError("");
    } catch (err) {
      setError(err.response?.data?.detail || err.message || "Unable to load monitoring telemetry.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, [refresh]);

  const handleAck = async (alertId) => {
    setBusyAlertId(alertId);
    try {
      await acknowledgeAlert(alertId);
      toast.success("Alert acknowledged.");
      await refresh();
    } catch (err) {
      if (err.response?.status !== 403) {
        toast.error(err.response?.data?.detail || "Unable to acknowledge alert.");
      }
    } finally {
      setBusyAlertId(null);
    }
  };

  const summary = data?.summary || {};
  const series = data?.series || [];
  const qualitySeries = series.filter((item) => item.metric_name === "quality_score");
  const latencySeries = series.filter((item) => item.metric_name !== "quality_score");
  const alerts = data?.alerts || [];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">Pipeline & Model Monitoring</h2>
          <p className="mt-1 text-sm text-aegis-muted">Live metrics and governance alerts persisted from pipeline runs and MonitorAgent checks.</p>
        </div>
        <button type="button" onClick={refresh} disabled={loading} className="ghost-button inline-flex items-center gap-2 px-3 py-2">
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
        </button>
      </div>

      {error ? <div role="alert" className="rounded-button border border-aegis-red/30 bg-aegis-red/10 p-3 text-sm text-aegis-red">{error}</div> : null}

      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
        <MetricCard label="Avg Endpoint Latency" value={`${summary.avg_latency_ms ?? 0}ms`} delta="Live probes" color="green" />
        <MetricCard label="Avg Data Quality" value={`${summary.avg_quality_percent ?? 100}%`} delta="Profile score" color="blue" />
        <MetricCard label="Recorded Metrics" value={String(summary.total_metrics ?? 0)} delta="Persisted" color="purple" />
        <MetricCard label="Open Alerts" value={String(summary.open_alerts ?? 0)} delta={`${alerts.length} total`} deltaType={summary.open_alerts ? "down" : "up"} color="orange" />
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <ChartPanel title="Quality Score Trend" empty={!qualitySeries.length}>
          <LineChart data={qualitySeries}>
            <CartesianGrid stroke="#2d3a4f" />
            <XAxis dataKey="label" stroke="#94a3b8" />
            <YAxis stroke="#94a3b8" domain={[0, 1]} />
            <Tooltip contentStyle={{ background: "#1a2234", border: "1px solid #2d3a4f" }} />
            <Line dataKey="value" stroke="#22c55e" strokeWidth={2} />
          </LineChart>
        </ChartPanel>
        <ChartPanel title="Latency & Volume Telemetry" empty={!latencySeries.length}>
          <BarChart data={latencySeries}>
            <CartesianGrid stroke="#2d3a4f" />
            <XAxis dataKey="label" stroke="#94a3b8" />
            <YAxis stroke="#94a3b8" />
            <Tooltip contentStyle={{ background: "#1a2234", border: "1px solid #2d3a4f" }} />
            <Bar dataKey="value" fill="#3b82f6" radius={[6, 6, 0, 0]} />
          </BarChart>
        </ChartPanel>
      </div>

      <section className="panel overflow-hidden">
        {alerts.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
            <thead className="bg-aegis-bg/70 text-aegis-muted">
              <tr>{["Severity", "Metric", "Threshold", "Actual", "Message", "Status", "Ack"].map((h) => <th key={h} className="px-5 py-4">{h}</th>)}</tr>
            </thead>
            <tbody>
              {alerts.map((alert) => (
                <tr key={alert.id} className="border-t border-aegis-border">
                  <td className="px-5 py-4">
                    <span className={`inline-block h-2.5 w-2.5 rounded-full ${alert.severity === "critical" ? "bg-aegis-red" : alert.severity === "high" || alert.severity === "warning" ? "bg-aegis-orange" : "bg-aegis-blue"}`} />
                    <span className="ml-2 capitalize">{alert.severity}</span>
                  </td>
                  <td className="px-5 py-4 font-mono text-white">{alert.metric_name}</td>
                  <td className="px-5 py-4 text-aegis-muted">{alert.threshold}</td>
                  <td className="px-5 py-4 text-aegis-text">{alert.actual_value}</td>
                  <td className="px-5 py-4 text-aegis-muted">{alert.message || "—"}</td>
                  <td className="px-5 py-4 text-xs">{alert.acknowledged ? <span className="text-aegis-green">Acknowledged</span> : <span className="text-aegis-orange">Open</span>}</td>
                  <td className="px-5 py-4">
                    <button
                      type="button"
                      disabled={alert.acknowledged || busyAlertId === alert.id}
                      onClick={() => handleAck(alert.id)}
                      className="ghost-button px-3 py-2 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {alert.acknowledged ? "Acked" : "Ack"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        ) : (
          <div className="flex min-h-[200px] flex-col items-center justify-center p-8 text-center">
            <ShieldAlert className="h-10 w-10 text-aegis-green" />
            <p className="mt-3 text-sm text-aegis-muted">No monitoring alerts recorded yet.</p>
          </div>
        )}
      </section>
    </div>
  );
}

function ChartPanel({ title, empty, children }) {
  return (
    <section className="panel p-5">
      <h2 className="mb-4 text-lg font-bold text-white">{title}</h2>
      {empty ? (
        <div className="flex h-64 items-center justify-center rounded-button border border-dashed border-aegis-border text-sm text-aegis-muted">
          Run a pipeline or MonitorAgent check to populate this chart.
        </div>
      ) : (
        <div className="h-64"><ResponsiveContainer>{children}</ResponsiveContainer></div>
      )}
    </section>
  );
}
