import { Activity, Bot, GitBranch, RefreshCw, Upload } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import MetricCard from "../components/MetricCard.jsx";
import PipelineTimeline from "../components/PipelineTimeline.jsx";
import { getDashboardSummary } from "../lib/api.js";

export default function Dashboard() {
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getDashboardSummary();
      setSummary(data);
      setError("");
    } catch (err) {
      setError(err.response?.data?.detail || err.message || "Unable to load dashboard summary.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, [refresh]);

  const counts = summary?.counts || {};
  const latest = summary?.latest_pipeline;
  const activity = summary?.recent_activity || [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">Control Center</h2>
          <p className="mt-1 text-sm text-aegis-muted">Zero-cost autonomous DataOps telemetry scoped to your accessible projects.</p>
        </div>
        <div className="flex gap-2">
          <Link to="/upload" className="gradient-button text-sm"><Upload className="h-4 w-4" /> Upload CSV</Link>
          <button type="button" onClick={refresh} disabled={loading} className="ghost-button inline-flex items-center gap-2 px-3 py-2">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </div>

      {error ? <div role="alert" className="rounded-button border border-aegis-red/30 bg-aegis-red/10 p-3 text-sm text-aegis-red">{error}</div> : null}

      <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-4">
        <MetricCard label="Available Agents" value={String(counts.active_agents ?? 13)} delta={`${counts.datasets ?? 0} datasets`} color="blue" />
        <MetricCard label="Pipelines Completed" value={String(counts.completed_pipelines ?? 0)} delta={`${counts.total_pipelines ?? 0} total`} color="green" />
        <MetricCard label="Success Rate" value={`${counts.success_rate ?? 100}%`} delta={`${counts.models ?? 0} models`} color="purple" />
        <MetricCard label="Pending Approvals" value={String(counts.pending_approvals ?? 0)} delta={`${counts.running_pipelines ?? 0} active`} deltaType={counts.pending_approvals ? "down" : "up"} color="orange" />
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.1fr_.9fr]">
        <section className="panel p-6">
          <div className="mb-6 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <GitBranch className="h-5 w-5 text-aegis-blue" />
              <h2 className="text-lg font-bold text-white">{latest ? `Latest Pipeline · ${latest.name}` : "Latest Pipeline"}</h2>
            </div>
            {latest ? <span className="rounded-full bg-aegis-blue/10 px-2.5 py-1 text-xs capitalize text-aegis-blue">{latest.status.replace("_", " ")}</span> : null}
          </div>
          {loading && !summary ? (
            <div className="h-48 skeleton" />
          ) : latest?.stages?.length ? (
            <PipelineTimeline steps={latest.stages} />
          ) : (
            <div className="rounded-button border border-dashed border-aegis-border p-8 text-center">
              <p className="text-sm text-aegis-muted">No pipeline runs yet. Upload a CSV to launch the governed LangGraph workflow.</p>
              <Link to="/upload" className="ghost-button mt-4 inline-flex items-center gap-2 px-4 py-2 text-sm">Go to Upload</Link>
            </div>
          )}
        </section>

        <section className="panel p-6">
          <div className="mb-6 flex items-center gap-3"><Activity className="h-5 w-5 text-aegis-green" /><h2 className="text-lg font-bold text-white">Recent Audit Activity</h2></div>
          {loading && !summary ? (
            <div className="h-48 skeleton" />
          ) : activity.length ? (
            <div className="space-y-3">
              {activity.slice(0, 6).map((entry) => (
                <div key={entry.id} className="flex gap-3 rounded-button border border-aegis-border bg-aegis-bg/50 p-3">
                  <Bot className="mt-0.5 h-4 w-4 shrink-0 text-aegis-blue" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-white">{entry.action} · <span className="text-aegis-muted">{entry.resource_type}</span></p>
                    <p className="truncate text-xs text-aegis-muted">{entry.rationale}</p>
                    <p className="mt-1 text-[11px] text-aegis-muted">{entry.created_at ? new Date(entry.created_at).toLocaleString() : ""}</p>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-aegis-muted">No audit activity recorded yet.</p>
          )}
        </section>
      </div>
    </div>
  );
}
