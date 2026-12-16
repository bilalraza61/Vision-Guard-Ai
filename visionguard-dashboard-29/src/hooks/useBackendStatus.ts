import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { API_CONFIG, API_ENDPOINTS, buildApiUrl } from '@/config/api';

export const BACKEND_HEALTH_KEY = ['backend-health'] as const;

const ONLINE_POLL_MS = 20_000;
const OFFLINE_POLL_MS = 5_000;
const HEALTH_TIMEOUT_MS = 5_000;

/** Pings the public /health endpoint. Needs no auth, so it works before data loads. */
async function pingBackend(): Promise<true> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
  try {
    const res = await fetch(buildApiUrl(API_ENDPOINTS.health), { cache: 'no-store', signal: controller.signal });
    // 502/503 mean a proxy answered but the backend itself is not up yet.
    if (res.status === 502 || res.status === 503) throw new Error(`Backend unavailable (${res.status})`);
    return true;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Shared backend reachability. Every caller shares one polling query, so mounting
 * it in several places costs a single request. Polls faster while offline.
 */
export function useBackendStatus() {
  const query = useQuery({
    queryKey: BACKEND_HEALTH_KEY,
    queryFn: pingBackend,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: (q) => (q.state.status === 'error' ? OFFLINE_POLL_MS : ONLINE_POLL_MS),
    refetchIntervalInBackground: false,
  });

  return {
    isOffline: query.status === 'error',
    isChecking: query.isFetching,
    lastOnlineAt: query.dataUpdatedAt || null,
    serverUrl: API_CONFIG.baseUrl,
    recheck: () => query.refetch(),
  };
}

/**
 * Mount once (in the dashboard layout): when the backend comes back after an
 * outage, refetch every query so pages recover without a manual reload.
 */
export function useReconnectRecovery() {
  const queryClient = useQueryClient();
  const { isOffline } = useBackendStatus();
  const wasOffline = useRef(false);

  useEffect(() => {
    if (isOffline) {
      wasOffline.current = true;
      return;
    }
    if (wasOffline.current) {
      wasOffline.current = false;
      queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== BACKEND_HEALTH_KEY[0] });
      toast.success('Reconnected to VisionGuard', { description: 'Live data has been refreshed.' });
    }
  }, [isOffline, queryClient]);
}
