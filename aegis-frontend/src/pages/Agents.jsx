import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Play, RefreshCw, Sparkles, Terminal } from "lucide-react";
import AgentCard from "../components/AgentCard.jsx";
import { useToast } from "../components/Toast.jsx";
import { useAgents } from "../hooks/useAgents.js";
import { listDatasets, listModels } from "../lib/api.js";

const QUICK_RUN_AGENTS = new Set(["ingestion", "quality", "cleaning", "pii"]);

export default function Agents() {
  const { agents, loading, error, refresh, executeAgent } = useAgents();
  const [datasets, setDatasets] = useState([]);
  const [models, setModels] = useState([]);
  const [selectedType, setSelectedType] = useState("quality");
  const [datasetId, setDatasetId] = useState("");
  const [compareDatasetId, setCompareDatasetId] = useState("");
  const [modelId, setModelId] = useState("");
  const [targetColumn, setTargetColumn] = useState("");
  const [mlTask, setMlTask] = useState("classification");
  const [transformRequest, setTransformRequest] = useState("drop duplicates");
  const [analyticsQuestion, setAnalyticsQuestion] = useState("Summarize row count and totals by category");
  const [endpointUrl, setEndpointUrl] = useState("http://127.0.0.1:8000");
  const [runningType, setRunningType] = useState(null);
  const [lastResult, setLastResult] = useState(null);
  const [runError, setRunError] = useState("");
  const toast = useToast();

  const loadContextOptions = useCallback(async () => {
    try {
      const [ds, md] = await Promise.all([listDatasets(), listModels()]);
      setDatasets(ds);
      setModels(md);
      if (ds.length && !datasetId) setDatasetId(ds[0].id);
      if (ds.length && !compareDatasetId) setCompareDatasetId(ds[0].id);
      if (md.length && !modelId) setModelId(md[0].id);
    } catch {
      // Datasets/models load silently; errors surface when executing.
    }
  }, [datasetId, compareDatasetId, modelId]);

  useEffect(() => { loadContextOptions(); }, [loadContextOptions]);

  const activeDataset = useMemo(
    () => datasets.find((item) => item.id === datasetId) || null,
    [datasets, datasetId]
  );

  const availableColumns = useMemo(
    () => Object.keys(activeDataset?.schema || {}),
    [activeDataset]
  );

  useEffect(() => {
    if (availableColumns.length && !availableColumns.includes(targetColumn)) {
      setTargetColumn(availableColumns[availableColumns.length - 1]);
    }
  }, [availableColumns, targetColumn]);

  const buildContextFor = (type) => {
    if (type === "explain" || type === "deploy") {
      return { model_id: modelId };
    }
    if (type === "monitor") {
      return {
        deployment_id: modelId || "local-api",
        model_id: modelId || "aegis-api",
        endpoint_url: endpointUrl,
        alert_thresholds: { latency_p95_ms: 500 },
      };
    }
    if (type === "drift") {
      return {
        model_id: modelId || "baseline-check",
        dataset_id: datasetId,
        current_dataset_id: compareDatasetId || datasetId,
      };
    }
    if (type === "ml") {
      return {
        dataset_id: datasetId,
        target_column: targetColumn,
        task: mlTask,
      };
    }
    if (type === "transform") {
      return {
        dataset_id: datasetId,
        source_dataset_id: datasetId,
        transformation_request: transformRequest,
        output_name: `${(activeDataset?.name || "dataset").replace(/[^A-Za-z0-9._-]/g, "_")}_silver`,
      };
    }
    if (type === "features") {
      const numericCols = availableColumns.filter((col) =>
        String(activeDataset?.schema?.[col] || "").toLowerCase().match(/int|float/)
      );
      const col = numericCols[0] || availableColumns[0];
      return {
        dataset_id: datasetId,
        transformation_plan: col
          ? { operations: [{ op: "derive_numeric", name: `${col}_scaled`, left: col, operator: "multiply", value: 1 }] }
          : { operations: [] },
      };
    }
    if (type === "analytics") {
      return {
        dataset_id: datasetId,
        mode: "natural_language_query",
        question: analyticsQuestion,
      };
    }
    return { dataset_id: datasetId };
  };

  const runAgent = async (type) => {
    setSelectedType(type);
    const needsDataset = !["explain", "deploy", "monitor"].includes(type);
    const needsModel = ["explain", "deploy"].includes(type);
    if (needsDataset && !datasetId) {
      toast.error("Upload or select a dataset first.");
      return;
    }
    if (needsModel && !modelId) {
      toast.error("Train a model first before running Explain or Deploy.");
      return;
    }
    setRunningType(type);
    setRunError("");
    try {
      const result = await executeAgent(type, buildContextFor(type));
      setLastResult({ type, result });
      toast.success(`${type} agent completed.`);
      await loadContextOptions();
    } catch (err) {
      if (err.response?.status === 403) return;
      const detail = err.response?.data?.detail;
      const message = typeof detail === "string" ? detail : detail?.message || detail?.error || err.message || "Agent execution failed.";
      setRunError(message);
      toast.error(message);
    } finally {
      setRunningType(null);
    }
  };

  const handleCardAction = (type) => {
    setSelectedType(type);
    if (QUICK_RUN_AGENTS.has(type) && datasetId) {
      runAgent(type);
    }
  };

  return (
    <div className="space-y-6">
      <section className="panel space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-bold text-white"><Sparkles className="h-5 w-5 text-aegis-blue" /> Guided Agent Workbench</h2>
            <p className="mt-1 text-sm text-aegis-muted">Pick a dataset or model once, then run any specialized DataOps, Governance, or MLOps agent with zero manual JSON.</p>
          </div>
          <button type="button" onClick={() => { refresh(); loadContextOptions(); }} disabled={loading} className="ghost-button inline-flex items-center gap-2 px-3 py-2">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-aegis-muted">Active Dataset</span>
            <select className="field" value={datasetId} onChange={(e) => setDatasetId(e.target.value)}>
              <option value="">Select a dataset…</option>
              {datasets.map((ds) => (
                <option key={ds.id} value={ds.id}>
                  {ds.name} ({ds.row_count ?? "?"} rows · {ds.gold_path ? "Gold" : ds.silver_path ? "Silver" : "Bronze"})
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-aegis-muted">Active Agent</span>
            <select className="field" value={selectedType} onChange={(e) => setSelectedType(e.target.value)}>
              {agents.map((agent) => <option key={agent.type} value={agent.type}>{agent.name} ({agent.type})</option>)}
            </select>
          </label>

          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-aegis-muted">Trained Model (for Explain / Deploy)</span>
            <select className="field" value={modelId} onChange={(e) => setModelId(e.target.value)}>
              <option value="">Select a model…</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.algorithm})</option>)}
            </select>
          </label>
        </div>

        {selectedType === "ml" ? (
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-aegis-muted">Target Column</span>
              <select className="field" value={targetColumn} onChange={(e) => setTargetColumn(e.target.value)}>
                {availableColumns.length ? availableColumns.map((col) => <option key={col} value={col}>{col}</option>) : <option value="">No columns detected</option>}
              </select>
            </label>
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-aegis-muted">Task Type</span>
              <select className="field" value={mlTask} onChange={(e) => setMlTask(e.target.value)}>
                <option value="classification">Classification</option>
                <option value="regression">Regression</option>
              </select>
            </label>
          </div>
        ) : null}

        {selectedType === "transform" ? (
          <div className="space-y-2">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-aegis-muted">Transformation Instruction (Safe Deterministic / LLM Planner)</span>
              <input className="field" value={transformRequest} onChange={(e) => setTransformRequest(e.target.value)} placeholder="e.g. drop duplicates, or groupby category and sum amount" />
            </label>
            <div className="flex flex-wrap gap-2">
              {["drop duplicates", "copy unchanged"].map((preset) => (
                <button key={preset} type="button" onClick={() => setTransformRequest(preset)} className="rounded-button border border-aegis-border bg-aegis-bg px-3 py-1 text-xs text-aegis-muted hover:text-white">
                  {preset}
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {selectedType === "drift" ? (
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-aegis-muted">Current Snapshot Dataset to Compare Against Baseline</span>
            <select className="field" value={compareDatasetId} onChange={(e) => setCompareDatasetId(e.target.value)}>
              {datasets.map((ds) => <option key={ds.id} value={ds.id}>{ds.name}</option>)}
            </select>
          </label>
        ) : null}

        {selectedType === "analytics" ? (
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-aegis-muted">Analytics Question</span>
            <input className="field" value={analyticsQuestion} onChange={(e) => setAnalyticsQuestion(e.target.value)} />
          </label>
        ) : null}

        {selectedType === "monitor" ? (
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-aegis-muted">Endpoint URL to Probe</span>
            <input className="field" value={endpointUrl} onChange={(e) => setEndpointUrl(e.target.value)} />
          </label>
        ) : null}

        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => runAgent(selectedType)} disabled={runningType !== null} className="gradient-button disabled:cursor-not-allowed disabled:opacity-50">
            <Play className="h-4 w-4" /> {runningType === selectedType ? `Running ${selectedType}…` : `Run ${selectedType} Agent`}
          </button>
          {runError ? <span className="text-sm text-aegis-red">{runError}</span> : null}
        </div>
      </section>

      {lastResult ? (
        <section className="panel space-y-3 border border-aegis-green/30 p-5">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-base font-bold text-white"><CheckCircle2 className="h-5 w-5 text-aegis-green" /> Output · {lastResult.type}</h3>
            <span className="inline-flex items-center gap-1 text-xs text-aegis-muted"><Terminal className="h-3.5 w-3.5" /> Live execution result</span>
          </div>
          <pre className="max-h-72 overflow-auto rounded-button border border-aegis-border bg-aegis-bg p-4 text-xs text-aegis-text">
            {JSON.stringify(lastResult.result, null, 2)}
          </pre>
        </section>
      ) : null}

      {error ? <div className="rounded-button border border-aegis-orange/40 bg-aegis-orange/10 px-4 py-3 text-sm text-aegis-orange">{error}</div> : null}

      {loading ? (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">{Array.from({ length: 6 }).map((_, index) => <div key={index} className="h-64 skeleton" />)}</div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {agents.map((agent) => (
            <AgentCard
              key={agent.type}
              agent={agent}
              selected={selectedType === agent.type}
              busy={runningType === agent.type}
              onExecute={handleCardAction}
            />
          ))}
        </div>
      )}
    </div>
  );
}
