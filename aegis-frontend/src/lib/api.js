import axios from "axios";

function resolveApiUrl() {
  if (import.meta.env.VITE_API_URL) return import.meta.env.VITE_API_URL;
  if (typeof window !== "undefined") {
    const { protocol, hostname, port } = window.location;
    const codespaceMatch = hostname.match(/^(.*)-(\d+)\.app\.github\.dev$/);
    if (codespaceMatch) {
      return `${protocol}//${codespaceMatch[1]}-8000.app.github.dev`;
    }
    if (import.meta.env.DEV && (hostname === "127.0.0.1" || hostname === "localhost")) {
      return `http://${hostname}:8000`;
    }
    if (!import.meta.env.DEV || (port && !["5173", "5174", "5175"].includes(port))) {
      return "/api";
    }
  }
  return "/api";
}

export const API_URL = resolveApiUrl();

const api = axios.create({ baseURL: API_URL, timeout: 15000 });

export async function listPipelines() {
  const { data } = await api.get("/pipelines/");
  return data.pipelines || [];
}

export async function createPipeline({ dataset_id, name, config = {} }) {
  const { data } = await api.post("/pipelines/", { dataset_id, name, config }, { timeout: 120000 });
  return data;
}

export async function resumePipeline(pipelineId) {
  const { data } = await api.post(`/pipelines/${encodeURIComponent(pipelineId)}/resume`, {}, { timeout: 120000 });
  return data;
}

export async function uploadDataset(file, name = file.name.replace(/\.csv$/i, "")) {
  const form = new FormData();
  form.append("file", file);
  form.append("name", name);
  const { data } = await api.post("/datasets/upload", form, { timeout: 60000 });
  return data;
}

export async function listDatasets(projectId) {
  const { data } = await api.get("/datasets/", { params: projectId ? { project_id: projectId } : {} });
  return data.datasets || [];
}

export async function downloadDataset(datasetId, layer = "silver") {
  const response = await api.get(`/datasets/${encodeURIComponent(datasetId)}/download`, {
    params: { layer },
    responseType: "blob",
    timeout: 60000
  });
  return response.data;
}

export async function downloadModel(modelId) {
  const response = await api.get(`/models/${encodeURIComponent(modelId)}/download`, {
    responseType: "blob",
    timeout: 60000
  });
  return response.data;
}

export async function listModels() {
  const { data } = await api.get("/models/");
  return data.models || [];
}

export async function promoteModel(modelId) {
  const { data } = await api.post(`/models/${encodeURIComponent(modelId)}/promote`);
  return data;
}

export async function downloadDeploymentPackage(modelId) {
  const response = await api.get(`/models/${encodeURIComponent(modelId)}/deployment-package`, {
    responseType: "blob",
    timeout: 60000
  });
  return response.data;
}

export async function getDashboardSummary() {
  const { data } = await api.get("/observability/dashboard");
  return data;
}

export async function getMonitoringSummary() {
  const { data } = await api.get("/observability/monitoring");
  return data;
}

export async function acknowledgeAlert(alertId) {
  const { data } = await api.post(`/observability/alerts/${encodeURIComponent(alertId)}/ack`);
  return data;
}

export async function getDatasetLineage(datasetId) {
  const { data } = await api.get(`/lineage/datasets/${encodeURIComponent(datasetId)}`);
  return data;
}

export async function getLineageImpact(datasetId) {
  const { data } = await api.get(`/lineage/impact/${encodeURIComponent(datasetId)}`);
  return data;
}

export async function executeAgentAction(type, context = {}) {
  const { data } = await api.post(`/agents/${encodeURIComponent(type)}/execute`, context, { timeout: 120000 });
  return data;
}

export async function registerAccount({ email, password, full_name, role }) {
  const { data } = await api.post("/auth/register", { email, password, full_name, role });
  return data;
}

export const tokenStore = {
  get: () => localStorage.getItem("aegis_token"),
  set: (token) => localStorage.setItem("aegis_token", token),
  clear: () => localStorage.removeItem("aegis_token")
};

api.interceptors.request.use((config) => {
  const token = tokenStore.get();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const original = error.config;
    if (error.response?.status === 401 && !original?._retry && tokenStore.get()) {
      original._retry = true;
      try {
        const { data } = await axios.post(`${API_URL}/auth/refresh`, null, { headers: { Authorization: `Bearer ${tokenStore.get()}` } });
        const token = data.access_token || data.token || data.jwt_token;
        if (token) {
          tokenStore.set(token);
          original.headers.Authorization = `Bearer ${token}`;
          return api(original);
        }
      } catch {
        tokenStore.clear();
        window.location.assign("/login");
      }
    }
    if (error.response?.status === 403) {
      window.dispatchEvent(new CustomEvent("aegis-toast", { detail: { type: "error", message: "You do not have permission for that action." } }));
    }
    return Promise.reject(error);
  }
);

export default api;
