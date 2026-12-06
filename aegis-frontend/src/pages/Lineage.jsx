import { Download, GitCommit, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import LineageGraph from "../components/LineageGraph.jsx";
import { useToast } from "../components/Toast.jsx";
import { downloadDataset, getDatasetLineage, getLineageImpact, listDatasets } from "../lib/api.js";

const LAYER_X = { bronze: 14, silver: 40, gold: 66, model: 88 };
const LAYER_LABEL = { bronze: "Bronze", silver: "Silver", gold: "Gold", model: "Model" };

function layoutGraph(lineage, impact) {
  const rawNodes = [
    ...(lineage?.nodes || []).map((n) => ({ ...n, layerKey: (n.layer || "bronze").toLowerCase() })),
    ...(impact?.affected_models || []).map((m) => ({ id: `model-${m.id}`, rawModelId: m.id, sourceDatasetId: m.dataset_id, name: m.name, layerKey: "model" })),
  ];
  const byLayer = {};
  rawNodes.forEach((node) => {
    byLayer[node.layerKey] = byLayer[node.layerKey] || [];
    byLayer[node.layerKey].push(node);
  });
  const positioned = [];
  Object.entries(byLayer).forEach(([layerKey, group]) => {
    group.forEach((node, idx) => {
      const y = ((idx + 1) / (group.length + 1)) * 80 + 10;
      positioned.push({
        id: node.id,
        name: node.name,
        layer: LAYER_LABEL[layerKey] || "Bronze",
        x: LAYER_X[layerKey] || 50,
        y,
      });
    });
  });
  const edges = [
    ...(lineage?.edges || []),
    ...(impact?.affected_models || []).map((m) => ({ source: m.dataset_id, target: `model-${m.id}` })),
  ];
  return { nodes: positioned, edges };
}

export default function Lineage() {
  const [datasets, setDatasets] = useState([]);
  const [selectedId, setSelectedId] = useState("");
  const [lineage, setLineage] = useState(null);
  const [impact, setImpact] = useState(null);
  const [loading, setLoading] = useState(true);
  const toast = useToast();

  const loadDatasets = useCallback(async () => {
    setLoading(true);
    try {
      const items = await listDatasets();
      setDatasets(items);
      if (items.length && !selectedId) {
        setSelectedId(items[0].id);
      }
    } catch {
      toast.error("Unable to load datasets for lineage.");
    } finally {
      setLoading(false);
    }
  }, [selectedId, toast]);

  useEffect(() => { loadDatasets(); }, [loadDatasets]);

  useEffect(() => {
    if (!selectedId) return;
    Promise.all([getDatasetLineage(selectedId), getLineageImpact(selectedId)])
      .then(([lin, imp]) => {
        setLineage(lin);
        setImpact(imp);
      })
      .catch(() => toast.error("Unable to load dataset lineage."));
  }, [selectedId, toast]);

  const selectedDataset = useMemo(
    () => datasets.find((d) => d.id === selectedId) || null,
    [datasets, selectedId]
  );

  const graph = useMemo(() => layoutGraph(lineage, impact), [lineage, impact]);

  const handleDownload = async (layer) => {
    if (!selectedDataset) return;
    try {
      const blob = await downloadDataset(selectedDataset.id, layer);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${selectedDataset.name}-${layer}.csv`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(err.response?.data?.detail || `No ${layer} layer artifact available.`);
    }
  };

  return (
    <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
      <section className="panel p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-white">Dataset Lineage & Medallion Trace</h2>
          <div className="flex items-center gap-2">
            <select className="field w-64" value={selectedId} onChange={(e) => setSelectedId(e.target.value)}>
              {datasets.length ? datasets.map((ds) => (
                <option key={ds.id} value={ds.id}>{ds.name} ({ds.gold_path ? "Gold" : ds.silver_path ? "Silver" : "Bronze"})</option>
              )) : <option value="">No datasets uploaded yet</option>}
            </select>
            <button type="button" onClick={loadDatasets} className="ghost-button p-2.5" aria-label="Refresh datasets">
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>
        {graph.nodes.length ? (
          <LineageGraph nodes={graph.nodes} edges={graph.edges} />
        ) : (
          <div className="flex min-h-[380px] flex-col items-center justify-center rounded-card border border-dashed border-aegis-border text-center">
            <GitCommit className="h-10 w-10 text-aegis-muted" />
            <p className="mt-3 text-sm text-aegis-muted">Upload a dataset and run a pipeline or transform agent to build lineage edges.</p>
          </div>
        )}
      </section>

      <aside className="panel space-y-5 p-5">
        <div>
          <h3 className="text-lg font-bold text-white">Impact Analysis</h3>
          <div className="mt-4 space-y-3">
            <div className="rounded-button border border-aegis-border bg-aegis-bg/60 p-3 text-sm text-aegis-text">
              {(lineage?.upstream || []).length} upstream source dataset(s)
            </div>
            <div className="rounded-button border border-aegis-border bg-aegis-bg/60 p-3 text-sm text-aegis-text">
              {(impact?.affected_datasets || []).length} downstream derived dataset(s)
            </div>
            <div className="rounded-button border border-aegis-border bg-aegis-bg/60 p-3 text-sm text-aegis-text">
              {(impact?.affected_models || []).length} downstream trained model(s)
            </div>
            <div className="rounded-button border border-aegis-border bg-aegis-bg/60 p-3 text-sm text-aegis-text">
              {(impact?.affected_deployments || []).length} downstream deployment(s)
            </div>
          </div>
        </div>

        {selectedDataset ? (
          <div className="border-t border-aegis-border pt-4">
            <h4 className="text-sm font-semibold text-white">Download Artifacts</h4>
            <div className="mt-3 flex flex-wrap gap-2">
              {selectedDataset.bronze_path ? <button type="button" onClick={() => handleDownload("bronze")} className="ghost-button inline-flex items-center gap-1.5 px-3 py-2 text-xs"><Download className="h-3.5 w-3.5" /> Bronze CSV</button> : null}
              {selectedDataset.silver_path ? <button type="button" onClick={() => handleDownload("silver")} className="ghost-button inline-flex items-center gap-1.5 px-3 py-2 text-xs"><Download className="h-3.5 w-3.5" /> Silver CSV</button> : null}
              {selectedDataset.gold_path ? <button type="button" onClick={() => handleDownload("gold")} className="ghost-button inline-flex items-center gap-1.5 px-3 py-2 text-xs"><Download className="h-3.5 w-3.5" /> Gold CSV</button> : null}
            </div>
          </div>
        ) : null}
      </aside>
    </div>
  );
}
