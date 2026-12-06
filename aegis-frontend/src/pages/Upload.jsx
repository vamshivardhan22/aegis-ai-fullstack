import { ArrowRight, Play, RefreshCw, Sparkles } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import UploadZone from "../components/UploadZone.jsx";
import { useToast } from "../components/Toast.jsx";
import { createPipeline, listDatasets, uploadDataset } from "../lib/api.js";

function buildSampleCsvFile() {
  const header = "order_id,customer_name,customer_email,segment,spend,churned";
  const rows = [];
  for (let i = 1; i <= 30; i += 1) {
    const segment = i % 2 === 0 ? "enterprise" : "growth";
    const spend = (120 + i * 25).toFixed(2);
    const churned = i % 5 === 0 ? 1 : 0;
    rows.push(`${i},Customer ${i},user${i}@example.com,${segment},${spend},${churned}`);
  }
  const csv = [header, ...rows].join("\n") + "\n";
  return new File([csv], "customer_orders_sample.csv", { type: "text/csv" });
}

export default function Upload() {
  const [file, setFile] = useState(null);
  const [uploadKey, setUploadKey] = useState(0);
  const [deduplicate, setDeduplicate] = useState(true);
  const [requireApproval, setRequireApproval] = useState(false);
  const [recent, setRecent] = useState([]);
  const [busy, setBusy] = useState(false);
  const [loadingRecent, setLoadingRecent] = useState(true);
  const [error, setError] = useState("");
  const [lastOutcome, setLastOutcome] = useState(null);
  const toast = useToast();

  const refreshRecent = useCallback(async () => {
    setLoadingRecent(true);
    try {
      setRecent(await listDatasets());
      setError("");
    } catch (err) {
      setError(err.response?.data?.detail || err.message || "Unable to load datasets.");
    } finally {
      setLoadingRecent(false);
    }
  }, []);

  useEffect(() => { refreshRecent(); }, [refreshRecent]);

  const startWithFile = async (selectedFile) => {
    if (!selectedFile) {
      toast.error("Choose a CSV file before starting a pipeline.");
      return;
    }
    setBusy(true);
    setError("");
    setLastOutcome(null);
    try {
      const dataset = await uploadDataset(selectedFile);
      setRecent((current) => [dataset, ...current.filter((item) => item.id !== dataset.id)]);
      const transformationPlan = deduplicate ? { operations: [{ op: "drop_duplicates" }] } : { operations: [] };
      const result = await createPipeline({
        dataset_id: dataset.id,
        config: {
          transformation_plan: transformationPlan,
          require_approval: requireApproval,
        },
      });
      const status = result.pipeline?.status || result.execution?.status;
      setLastOutcome({ dataset, pipeline: result.pipeline, status });
      if (status === "approval_required") {
        window.dispatchEvent(new CustomEvent("aegis-approvals-updated"));
        toast.info("CSV processed and sensitive fields masked. Human approval is required before publication.");
      } else if (status === "completed") {
        toast.success("CSV pipeline completed and Silver output was published.");
      } else {
        const message = result.pipeline?.error_message || "Pipeline did not complete.";
        setError(message);
        toast.error("Pipeline failed. Review the error before retrying.");
      }
      setFile(null);
      setUploadKey((k) => k + 1);
      await refreshRecent();
    } catch (err) {
      const message = err.response?.data?.detail || err.message || "Upload or pipeline execution failed.";
      setError(typeof message === "string" ? message : JSON.stringify(message));
      toast.error("Upload or pipeline execution failed.");
    } finally {
      setBusy(false);
    }
  };

  const start = () => startWithFile(file);
  const startSample = () => startWithFile(buildSampleCsvFile());

  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
      <section className="space-y-4">
        <UploadZone key={uploadKey} onUpload={setFile} />
        <div className="panel flex flex-wrap gap-5 p-4 text-sm text-aegis-text">
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={deduplicate} onChange={(e) => setDeduplicate(e.target.checked)} className="h-4 w-4 accent-aegis-blue" />
            Auto-deduplicate exact rows
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2">
            <input type="checkbox" checked={requireApproval} onChange={(e) => setRequireApproval(e.target.checked)} className="h-4 w-4 accent-aegis-blue" />
            Always require human approval gate
          </label>
        </div>
        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={!file || busy} onClick={start} className="gradient-button disabled:cursor-not-allowed disabled:opacity-50">
            <Play className="h-4 w-4" /> {busy ? "Uploading and processing…" : "Upload and Start Pipeline"}
          </button>
          <button type="button" disabled={busy} onClick={startSample} className="ghost-button inline-flex items-center gap-2 px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-50">
            <Sparkles className="h-4 w-4 text-aegis-blue" /> {busy ? "Running Demo…" : "Try Sample CSV (1-Click Demo)"}
          </button>
        </div>
        <p className="text-sm text-aegis-muted">Accepts UTF-8 CSV files up to 10 MiB. Profiles schema, checks quality, masks PII automatically, and pauses for human approval when sensitive fields are detected.</p>

        {lastOutcome ? (
          <div className="panel flex flex-wrap items-center justify-between gap-3 border border-aegis-blue/30 p-4">
            <div>
              <p className="text-sm font-semibold text-white">{lastOutcome.dataset.name} · {lastOutcome.dataset.row_count} rows · {lastOutcome.dataset.column_count} columns</p>
              <p className="text-xs text-aegis-muted">Pipeline status: <span className="font-semibold text-aegis-text">{lastOutcome.status}</span></p>
            </div>
            <div className="flex gap-2">
              {lastOutcome.status === "approval_required" ? (
                <Link to="/approvals" className="gradient-button text-xs">Review Approval <ArrowRight className="h-3.5 w-3.5" /></Link>
              ) : (
                <Link to="/pipelines" className="ghost-button inline-flex items-center gap-1.5 px-3 py-2 text-xs">View Pipelines <ArrowRight className="h-3.5 w-3.5" /></Link>
              )}
            </div>
          </div>
        ) : null}

        {error ? <div role="alert" className="rounded-button border border-aegis-red/30 bg-aegis-red/10 p-3 text-sm text-aegis-red">{error}</div> : null}
      </section>

      <aside className="panel p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-white">Your datasets</h2>
          <button type="button" onClick={refreshRecent} disabled={loadingRecent} aria-label="Refresh datasets" className="ghost-button p-2"><RefreshCw className={`h-4 w-4 ${loadingRecent ? "animate-spin" : ""}`} /></button>
        </div>
        {loadingRecent ? <div className="mt-4 h-24 skeleton" /> : recent.length ? (
          <div className="mt-4 space-y-3">
            {recent.slice(0, 10).map((dataset) => (
              <div key={dataset.id} className="rounded-button border border-aegis-border bg-aegis-bg/60 px-3 py-3">
                <p className="break-all text-sm font-medium text-aegis-text">{dataset.name}</p>
                <p className="mt-1 text-xs text-aegis-muted">{dataset.row_count ?? "Unknown"} rows · {dataset.column_count ?? "Unknown"} columns · {dataset.gold_path ? "Gold" : dataset.silver_path ? "Silver" : "Bronze"}</p>
              </div>
            ))}
          </div>
        ) : <p className="mt-4 text-sm text-aegis-muted">No datasets uploaded yet.</p>}
      </aside>
    </div>
  );
}
