import { useCallback, useEffect, useState } from "react";
import type { ModelsResponse } from "../../shared/aiReview.ts";
import { call } from "./useLocalReviews.ts";

/**
 * The latest models each CLI offers, in its own order, for a reviewer's model menu.
 * Asked for once `enabled`; the server keeps the list for an hour, and
 * `refresh` asks the CLIs again.
 */
export function useModels(enabled: boolean) {
  const [models, setModels] = useState<ModelsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true);
    setError(null);
    try {
      setModels(await call<ModelsResponse>(`/api/local/models${refresh ? "?refresh=1" : ""}`));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (enabled) void load(false);
  }, [enabled, load]);

  const refresh = useCallback(() => load(true), [load]);
  return { models, loading, error, refresh };
}
