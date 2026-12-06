import { useCallback, useEffect, useState } from "react";
import api, { executeAgentAction } from "../lib/api.js";

export function useAgents() {
  const [agents, setAgents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await api.get("/agents/");
      if (Array.isArray(data?.agents)) {
        setAgents(data.agents);
      } else if (Array.isArray(data?.agent_types)) {
        setAgents(data.agent_types.map((type) => ({ type, name: type, status: "idle", tasks: 0, success: 0, failed: 0 })));
      } else {
        setAgents([]);
      }
      setError("");
    } catch (err) {
      setError(err.response?.data?.detail || err.message || "Unable to load agents.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, [refresh]);

  const executeAgent = async (type, context = {}) => {
    const data = await executeAgentAction(type, context);
    await refresh();
    return data;
  };

  return { agents, loading, error, refresh, executeAgent };
}
