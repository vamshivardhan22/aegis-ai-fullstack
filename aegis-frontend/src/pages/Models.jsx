import { BrainCircuit, CheckCircle2, Download, Package, Play, RefreshCw, Sparkles } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useToast } from "../components/Toast.jsx";
import {
  downloadDeploymentPackage,
  downloadModel,
  executeAgentAction,
  listDatasets,
  listModels,
  promoteModel,
} from "../lib/api.js";
import { cn } from "../lib/utils.js";

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export default function Models() {
  const [models, setModels] = useState([]);
  const [datasets, setDatasets] = useState([]);
  const [datasetId, setDatasetId] = useState("");
  const [targetColumn, setTargetColumn] = useState("");
  const [task, setTask] = useState("classification");
  const [training, setTraining] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [explanations, setExplanations] = useState({});
  const toast = useToast();

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [modelList, datasetList] = await Promise.all([listModels(), listDatasets()]);
      setModels(modelList);
      setDatasets(datasetList);
      if (datasetList.length && !datasetId) {
        setDatasetId(datasetList[0].id);
      }
      setError("");
    } catch (err) {
      setError(err.response?.data?.detail || err.message || "Unable to load model registry.");
    } finally {
      setLoading(false);
    }
  }, [datasetId]);

  useEffect(() => { refresh(); }, [refresh]);

  const activeDataset = useMemo(
    () => datasets.find((d) => d.id === datasetId) || null,
    [datasets, datasetId]
  );

  const columns = useMemo(() => Object.keys(activeDataset?.schema || {}), [activeDataset]);

  useEffect(() => {
    if (columns.length && !columns.includes(targetColumn)) {
      setTargetColumn(columns[columns.length - 1]);
    }
  }, [columns, targetColumn]);

  const train = async () => {
    if (!datasetId || !targetColumn) {
      toast.error("Select a dataset and target column first.");
      return;
    }
    setTraining(true);
    try {
      await executeAgentAction("ml", { dataset_id: datasetId, target_column: targetColumn, task });
      toast.success("Model trained and registered.");
      await refresh();
    } catch (err) {
      toast.error(err.response?.data?.detail || err.message || "Model training failed.");
    } finally {
      setTraining(false);
    }
  };

  const download = async (model) => {
    setBusyId(model.id);
    try {
      const blob = await downloadModel(model.id);
      saveBlob(blob, `${model.name.replace(/[^A-Za-z0-9._-]/g, "_")}.joblib`);
    } catch (err) {
      setError(err.response?.data?.detail || err.message || "Unable to download model artifact.");
    } finally {
      setBusyId(null);
    }
  };

  const downloadDeployZip = async (model) => {
    setBusyId(model.id);
    try {
      const blob = await downloadDeploymentPackage(model.id);
      saveBlob(blob, `${model.name.replace(/[^A-Za-z0-9._-]/g, "_")}-deploy.zip`);
      toast.success("FastAPI + Docker deployment package downloaded.");
    } catch (err) {
      toast.error(err.response?.data?.detail || err.message || "Unable to build deployment package.");
    } finally {
      setBusyId(null);
    }
  };

  const promote = async (model) => {
    setBusyId(model.id);
    try {
      await promoteModel(model.id);
      toast.success(`${model.name} promoted to active.`);
      await refresh();
    } catch (err) {
      toast.error(err.response?.data?.detail || err.message || "Unable to promote model.");
    } finally {
      setBusyId(null);
    }
  };

  const explain = async (model) => {
    setBusyId(model.id);
    try {
      const result = await executeAgentAction("explain", { model_id: model.id });
      setExplanations((prev) => ({ ...prev, [model.id]: result }));
      toast.success("SHAP explanation generated.");
    } catch (err) {
      toast.error(err.response?.data?.detail || err.message || "Unable to explain model.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-white">Model registry</h2>
          <p className="mt-1 text-sm text-aegis-muted">Train, explain (SHAP), promote, and package models for zero-cost deployment.</p>
        </div>
        <button type="button" onClick={refresh} disabled={loading} className="ghost-button inline-flex items-center gap-2 px-3 py-2">
          <RefreshCw className={cn("h-4 w-4", loading && "animate-spin")} /> Refresh
        </button>
      </div>

      <section className="panel space-y-3 p-5">
        <h3 className="text-base font-semibold text-white">Train a Baseline Model (Zero-Cost Scikit-Learn)</h3>
        <div className="grid gap-3 md:grid-cols-4">
          <select className="field" value={datasetId} onChange={(e) => setDatasetId(e.target.value)}>
            <option value="">Select dataset…</option>
            {datasets.map((ds) => <option key={ds.id} value={ds.id}>{ds.name} ({ds.row_count ?? "?"} rows)</option>)}
          </select>
          <select className="field" value={targetColumn} onChange={(e) => setTargetColumn(e.target.value)}>
            {columns.length ? columns.map((c) => <option key={c} value={c}>{c}</option>) : <option value="">Target column…</option>}
          </select>
          <select className="field" value={task} onChange={(e) => setTask(e.target.value)}>
            <option value="classification">Classification</option>
            <option value="regression">Regression</option>
          </select>
          <button type="button" onClick={train} disabled={training || !datasetId || !targetColumn} className="gradient-button justify-center disabled:opacity-50">
            <Play className="h-4 w-4" /> {training ? "Training…" : "Train Model"}
          </button>
        </div>
      </section>

      {error ? <div role="alert" className="rounded-button border border-aegis-red/30 bg-aegis-red/10 p-3 text-sm text-aegis-red">{error}</div> : null}

      {loading ? <div className="h-48 skeleton" /> : models.length ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {models.map((model) => {
            const exp = explanations[model.id];
            return (
              <article key={model.id} className="panel space-y-4 p-5">
                <div className="flex items-start gap-3">
                  <div className="rounded-button border border-aegis-blue/20 bg-aegis-blue/10 p-2"><BrainCircuit className="h-5 w-5 text-aegis-blue" /></div>
                  <div className="min-w-0 flex-1">
                    <h3 className="break-words font-semibold text-white">{model.name}</h3>
                    <p className="mt-1 text-xs text-aegis-muted">{model.algorithm} · {model.problem_type || "unknown task"}</p>
                    <p className="mt-1 text-xs text-aegis-muted">Dataset: {model.dataset_name || model.dataset_id}</p>
                  </div>
                  <span className={cn("rounded-full px-2.5 py-1 text-xs capitalize", model.is_active ? "bg-aegis-green/10 text-aegis-green" : "bg-aegis-blue/10 text-aegis-blue")}>
                    {model.is_active ? "active" : model.status}
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  {Object.entries(model.metrics || {}).map(([key, value]) => (
                    <div key={key} className="rounded-button border border-aegis-border bg-aegis-bg/60 p-3">
                      <p className="text-xs text-aegis-muted">{key.replaceAll("_", " ")}</p>
                      <p className="mt-1 text-lg font-semibold text-white">{typeof value === "number" ? value.toFixed(4) : String(value)}</p>
                    </div>
                  ))}
                </div>

                {exp ? (
                  <div className="rounded-button border border-aegis-purple/30 bg-aegis-bg/70 p-3 text-xs">
                    <p className="font-semibold text-white">{exp.summary}</p>
                    {Array.isArray(exp.top_features) ? (
                      <div className="mt-2 flex flex-wrap gap-2">
                        {exp.top_features.slice(0, 5).map((f) => (
                          <span key={f.name} className="rounded-button border border-aegis-border px-2 py-1 text-aegis-text">
                            {f.name}: {typeof f.importance === "number" ? f.importance.toFixed(3) : f.importance} ({f.direction})
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-aegis-border pt-3">
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={busyId === model.id} onClick={() => explain(model)} className="ghost-button inline-flex items-center gap-1.5 px-3 py-1.5 text-xs">
                      <Sparkles className="h-3.5 w-3.5" /> Explain
                    </button>
                    {!model.is_active ? (
                      <button type="button" disabled={busyId === model.id} onClick={() => promote(model)} className="ghost-button inline-flex items-center gap-1.5 px-3 py-1.5 text-xs">
                        <CheckCircle2 className="h-3.5 w-3.5 text-aegis-green" /> Promote
                      </button>
                    ) : null}
                    <button type="button" disabled={!model.artifact_available || busyId === model.id} onClick={() => downloadDeployZip(model)} className="ghost-button inline-flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50">
                      <Package className="h-3.5 w-3.5" /> Deploy ZIP
                    </button>
                  </div>
                  <button type="button" disabled={!model.artifact_available || busyId === model.id} onClick={() => download(model)} className="ghost-button inline-flex items-center gap-1.5 px-3 py-1.5 text-xs disabled:opacity-50">
                    <Download className="h-3.5 w-3.5" /> .joblib
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="panel flex min-h-[260px] flex-col items-center justify-center p-8 text-center">
          <BrainCircuit className="h-12 w-12 text-aegis-muted" />
          <h3 className="mt-3 text-lg font-semibold text-white">No trained models yet</h3>
          <p className="mt-2 max-w-md text-sm text-aegis-muted">Pick a dataset and target column above to train a baseline Random Forest model at zero cost.</p>
        </div>
      )}
    </div>
  );
}
