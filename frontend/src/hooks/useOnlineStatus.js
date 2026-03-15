import { useState, useEffect, useCallback } from 'react';

/**
 * Hook to track online/offline status and backend reachability.
 * Uses both browser navigator.onLine and periodic health checks.
 */
export default function useOnlineStatus(healthUrl = '/api/health', intervalMs = 30000) {
  const [browserOnline, setBrowserOnline] = useState(navigator.onLine);
  const [backendReachable, setBackendReachable] = useState(true);

  // Browser online/offline events
  useEffect(() => {
    const onOnline = () => setBrowserOnline(true);
    const onOffline = () => setBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Periodic health check against backend
  const checkHealth = useCallback(async () => {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(healthUrl, { signal: controller.signal });
      clearTimeout(timeout);
      setBackendReachable(res.ok);
    } catch {
      setBackendReachable(false);
    }
  }, [healthUrl]);

  useEffect(() => {
    checkHealth();
    const id = setInterval(checkHealth, intervalMs);
    return () => clearInterval(id);
  }, [checkHealth, intervalMs]);

  return {
    browserOnline,
    backendReachable,
    isFullyOnline: browserOnline && backendReachable,
    recheckNow: checkHealth,
  };
}
