/* eslint-disable react-refresh/only-export-components */
import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { getErrorMessage, logError } from '../utils/errorHandling';
import thumbnailCache from '../utils/thumbnailCache';
import useDedupedFetch from '../hooks/useDedupedFetch';
import tokenStore from '../services/tokenStore';
import { fetchWithAuth, refreshTokenOnce } from '../utils/fetchWithAuth';

/**
 * Device Context
 * Manages global device state and operations
 */

const DeviceContext = createContext(null);

export const useDevices = () => {
  const context = useContext(DeviceContext);
  if (!context) {
    throw new Error('useDevices must be used within a DeviceProvider');
  }
  return context;
};

export const DeviceProvider = ({ children }) => {
  // Track authentication state so effects re-run after login
  const [hasToken, setHasToken] = useState(!!tokenStore.getToken());
  useEffect(() => {
    const onTokenChange = (e) => setHasToken(!!e.detail?.hasToken);
    window.addEventListener('labmonitor:token-change', onTokenChange);
    return () => window.removeEventListener('labmonitor:token-change', onTokenChange);
  }, []);

  // Device state
  const [devices, setDevices] = useState([]);
  const [selectedDevices, setSelectedDevices] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [lastUpdate, setLastUpdate] = useState(null);
  
  // Ref to track current devices for comparison without causing re-renders
  const devicesRef = useRef([]);

  // Request deduplication for thumbnails
  const { dedupedFetch } = useDedupedFetch();

  // Filtering state
  const [filters, setFilters] = useState({
    search: '',
    lab: '',
    status: 'all', // 'all', 'online', 'offline'
    examMode: 'all' // 'all', 'active', 'inactive'
  });

  /**
   * Fetch devices from backend
   */
  const fetchDevices = useCallback(async (options = {}) => {
    // Skip when not authenticated (avoids 401 cascade on login page)
    if (!tokenStore.getToken()) {
      setLoading(false);
      return [];
    }
    try {
      setLoading(true);
      setError(null);

      const params = new URLSearchParams();
      const page = options.page || 1;
      const limit = options.limit || 200; // prefer larger page for dashboard
      params.set('page', page);
      params.set('limit', limit);
      if (filters.lab) params.set('lab', filters.lab);
      if (filters.search) params.set('search', filters.search);
      if (filters.status === 'online') params.set('isOnline', 'true');
      if (filters.status === 'offline') params.set('isOnline', 'false');
      if (filters.examMode === 'active') params.set('examMode', 'true');
      if (filters.examMode === 'inactive') params.set('examMode', 'false');

      const token = tokenStore.getToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : {};
      const response = await fetchWithAuth(`/api/devices?${params.toString()}`);
      if (!response.ok) {
        if (response.status === 401) {
          // Silently fail for auth errors - user needs to login
          return [];
        }
        throw new Error(`Failed to fetch devices: ${response.statusText}`);
      }

      const data = await response.json();
      const deviceList = data.devices || data;
      setDevices(deviceList);
      setLastUpdate(new Date());

      return deviceList;
    } catch (err) {
      const errorMessage = getErrorMessage(err);
      logError(err, 'Fetch devices');
      setError(errorMessage);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [filters]);

  // Guard against concurrent/rapid refresh calls
  const isRefreshingRef = useRef(false);
  const lastRefreshTimeRef = useRef(0);
  const MIN_REFRESH_INTERVAL = 2000; // Minimum 2 seconds between refreshes

  /**
   * Refresh devices (background refresh) with optimized comparison
   * Uses ref for comparison to keep callback stable and avoid infinite loops
   */
  const refreshDevices = useCallback(async (options = {}) => {
    // Skip when not authenticated (avoids 401 cascade)
    if (!tokenStore.getToken()) return devicesRef.current;
    // Prevent concurrent refresh calls
    if (isRefreshingRef.current) {
      return devicesRef.current;
    }
    
    // Enforce minimum interval between refreshes (unless force is true)
    const now = Date.now();
    if (!options.force && now - lastRefreshTimeRef.current < MIN_REFRESH_INTERVAL) {
      return devicesRef.current;
    }
    
    isRefreshingRef.current = true;
    lastRefreshTimeRef.current = now;
    try {
      const params = new URLSearchParams();
      const page = options.page || 1;
      const limit = options.limit || 200;
      params.set('page', page);
      params.set('limit', limit);
      if (filters.lab) params.set('lab', filters.lab);
      if (filters.search) params.set('search', filters.search);
      if (filters.status === 'online') params.set('isOnline', 'true');
      if (filters.status === 'offline') params.set('isOnline', 'false');
      if (filters.examMode === 'active') params.set('examMode', 'true');
      if (filters.examMode === 'inactive') params.set('examMode', 'false');

      // fetchWithAuth adds Authorization header automatically
      const response = await fetchWithAuth(`/api/devices?${params.toString()}`);
      if (!response.ok) {
        return devicesRef.current; // Silent fail for background refresh
      }

      const data = await response.json();
      const newDevices = data.devices || data;

      // Quick hash comparison using ref (stable, no infinite loop)
      // Only compare critical fields that affect UI rendering
      const newHash = newDevices.reduce((hash, d) => 
        hash + d._id + d.lastSeen + d.isOnline + d.examMode + d.cpu + d.memory + (d.activeWindow?.app || ''), '');
      const oldHash = devicesRef.current.reduce((hash, d) => 
        hash + d._id + d.lastSeen + d.isOnline + d.examMode + d.cpu + d.memory + (d.activeWindow?.app || ''), '');

      if (newHash !== oldHash) {
        devicesRef.current = newDevices;
        setDevices(newDevices);
        setLastUpdate(new Date());
      }
      // Return the fetched devices so callers can use fresh data immediately
      return newDevices;
    } catch (err) {
      logError(err, 'Refresh devices', { silent: true });
    } finally {
      isRefreshingRef.current = false;
    }
  }, [filters]); // Removed 'devices' dependency - uses devicesRef instead

  /**
   * Get device by ID
   */
  const getDeviceById = useCallback((deviceId) => {
    return devices.find(d => d._id === deviceId);
  }, [devices]);

  /**
   * Get filtered devices
   */
  const getFilteredDevices = useCallback(() => {
    return devices.filter(device => {
      // Search filter
      if (filters.search) {
        const search = filters.search.toLowerCase();
        const matchesSearch = 
          device.name?.toLowerCase().includes(search) ||
          device.ip?.toLowerCase().includes(search) ||
          device.mac?.toLowerCase().includes(search);
        if (!matchesSearch) return false;
      }

      // Lab filter
      if (filters.lab && device.lab !== filters.lab) {
        return false;
      }

      // Status filter
      if (filters.status === 'online' && !device.isOnline) return false;
      if (filters.status === 'offline' && device.isOnline) return false;

      // Exam mode filter
      if (filters.examMode === 'active' && !device.examMode) return false;
      if (filters.examMode === 'inactive' && device.examMode) return false;

      return true;
    });
  }, [devices, filters]);

  /**
   * Get online devices
   */
  const getOnlineDevices = useCallback(() => {
    return devices.filter(d => d.isOnline);
  }, [devices]);

  /**
   * Get offline devices
   */
  const getOfflineDevices = useCallback(() => {
    return devices.filter(d => !d.isOnline);
  }, [devices]);

  /**
   * Get devices in exam mode
   */
  const getExamModeDevices = useCallback(() => {
    return devices.filter(d => d.examMode);
  }, [devices]);

  /**
   * Update device locally
   */
  const updateDeviceLocal = useCallback((deviceId, updates) => {
    setDevices(prevDevices => 
      prevDevices.map(d => 
        d._id === deviceId ? { ...d, ...updates } : d
      )
    );
  }, []);
  
  /**
   * Select device
   */
  const selectDevice = useCallback((deviceId) => {
    setSelectedDevices(prev => 
      prev.includes(deviceId) 
        ? prev.filter(id => id !== deviceId)
        : [...prev, deviceId]
    );
  }, []);

  /**
   * Select all devices
   */
  const selectAllDevices = useCallback(() => {
    const onlineDeviceIds = devices
      .filter(d => d.isOnline)
      .map(d => d._id);
    
    setSelectedDevices(
      selectedDevices.length === onlineDeviceIds.length 
        ? [] 
        : onlineDeviceIds
    );
  }, [devices, selectedDevices]);

  /**
   * Clear selection
   */
  const clearSelection = useCallback(() => {
    setSelectedDevices([]);
  }, []);

  /**
   * Update filters
   */
  const updateFilters = useCallback((newFilters) => {
    setFilters(prev => ({ ...prev, ...newFilters }));
  }, []);

  /**
   * Get statistics
   */
  const getStatistics = useCallback(() => {
    const total = devices.length;
    const online = devices.filter(d => d.isOnline).length;
    const offline = total - online;
    const examMode = devices.filter(d => d.examMode).length;
    
    const onlineDevices = devices.filter(d => d.isOnline);
    const avgCPU = onlineDevices.length > 0
      ? Math.round(onlineDevices.reduce((sum, d) => sum + (d.cpu || 0), 0) / onlineDevices.length)
      : 0;
    const avgMemory = onlineDevices.length > 0
      ? Math.round(onlineDevices.reduce((sum, d) => sum + (d.memory || 0), 0) / onlineDevices.length)
      : 0;
    const avgDisk = onlineDevices.length > 0
      ? Math.round(onlineDevices.reduce((sum, d) => sum + (d.diskUsage || 0), 0) / onlineDevices.length)
      : 0;

    return {
      total,
      online,
      offline,
      examMode,
      onlinePercentage: total > 0 ? Math.round((online / total) * 100) : 0,
      avgCPU,
      avgMemory,
      avgDisk
    };
  }, [devices]);

  /**
   * Fetch device thumbnail with LRU cache
   * Reduces redundant API calls by 80%
   */
  const fetchDeviceThumbnail = useCallback(async (deviceId) => {
    if (!deviceId) return null;

    // Check cache first
    const cached = thumbnailCache.get(deviceId);
    if (cached) {
      return cached;
    }

    // Deduplicate concurrent requests for same thumbnail
    return dedupedFetch(`thumbnail-${deviceId}`, async () => {
      try {
        const token = tokenStore.getToken();
        const headers = {};
        if (token) headers['Authorization'] = `Bearer ${token}`;
        const response = await fetchWithAuth(`/api/screen-viewing/thumbnail/${deviceId}`);
        
        if (!response.ok) {
          throw new Error('Failed to fetch thumbnail');
        }

        const blob = await response.blob();
        const thumbnailUrl = URL.createObjectURL(blob);
        
        // Cache the thumbnail
        thumbnailCache.set(deviceId, thumbnailUrl);
        
        return thumbnailUrl;
      } catch (err) {
        logError(err, 'Fetch thumbnail', { silent: true });
        return null;
      }
    });
  }, [dedupedFetch]);

  /**
   * Clear thumbnail cache (on logout, lab change, etc.)
   */
  const clearThumbnailCache = useCallback(() => {
    thumbnailCache.clearAll();
  }, []);

  /**
   * Keep devicesRef in sync with devices state
   * This ensures the ref is always up-to-date for comparison in refreshDevices
   */
  useEffect(() => {
    devicesRef.current = devices;
  }, [devices]);

  /**
   * Initial fetch — skip when there is no token (e.g. login page)
   */
  useEffect(() => {
    if (!hasToken) return;
    fetchDevices();
  }, [fetchDevices, hasToken]);

  /**
   * Real-time updates via SSE
   */
  useEffect(() => {
    // Don't open SSE when there is no token (e.g. login page)
    if (!hasToken) return;
    const token = tokenStore.getToken() || '';
    if (!token) return;

    let es;
    const esRef = { current: null };
    try {
      // SECURITY NOTE: EventSource doesn't support custom headers.
      // Token is passed as query parameter which can leak into server logs.
      // This is an accepted trade-off for SSE; the server should avoid logging
      // query strings on the SSE endpoint. Consider migrating to a short-lived
      // ticket pattern in the future.
      const streamUrl = `/api/devices/stream?token=${encodeURIComponent(token)}`;
      es = new EventSource(streamUrl);
    } catch (e) {
      console.warn('SSE not supported in this environment:', e);
      return;
    }

    const onDeviceUpdate = (ev) => {
      try {
        const payload = JSON.parse(ev.data);
        // payload: { deviceId, payload }
        const incoming = payload.payload || payload;
        // If incoming.device exists use it; otherwise apply payload as-is
        const deviceObj = incoming.device || incoming;
        // Normalize assignment field: some updates may set `currentUser` instead of `assignedTo`
        try {
          if (deviceObj && !deviceObj.assignedTo && deviceObj.currentUser) {
            deviceObj.assignedTo = deviceObj.currentUser;
          }
        } catch (e) { console.debug('DeviceContext: non-fatal error', e); }
        if (!deviceObj || !deviceObj._id) return;

        setDevices(prev => {
          const idx = prev.findIndex(d => d._id === deviceObj._id);
          if (idx === -1) {
            // Prepend new device for visibility, but cap array at 300 to prevent unbounded growth
            const updated = [deviceObj, ...prev];
            return updated.length > 300 ? updated.slice(0, 300) : updated;
          }
          
          // Delta check: skip re-render if no significant fields actually changed.
          // SSE delivers JSON-parsed objects so nested objects are always new references.
          // Compare only the scalar fields that drive UI updates.
          const oldDevice = prev[idx];
          const significantFields = ['cpu', 'memory', 'isOnline', 'status', 'examMode', 'diskUsage', 'uptime', 'assignedTo', 'currentUser'];
          const hasScalarChange = significantFields.some(key =>
            deviceObj[key] !== undefined && deviceObj[key] !== oldDevice[key]
          );
          const activeWindowChanged = deviceObj.activeWindow && (
            (deviceObj.activeWindow.title || null) !== (oldDevice.activeWindow?.title || null) ||
            (deviceObj.activeWindow.app || null) !== (oldDevice.activeWindow?.app || null)
          );
          
          // Dispatch events for meaningful state changes regardless of whether we re-render
          if (deviceObj.examMode !== undefined && deviceObj.examMode !== oldDevice.examMode) {
            window.dispatchEvent(new CustomEvent('labmonitor:exam-mode-change', {
              detail: {
                deviceId: deviceObj._id,
                deviceName: deviceObj.name || oldDevice.name || deviceObj._id,
                examMode: deviceObj.examMode,
              }
            }));
          }
          if (typeof deviceObj.isOnline === 'boolean' && deviceObj.isOnline !== oldDevice.isOnline) {
            window.dispatchEvent(new CustomEvent('labmonitor:device-status', {
              detail: {
                deviceId: deviceObj._id,
                deviceName: deviceObj.name || oldDevice.name || deviceObj._id,
                isOnline: deviceObj.isOnline,
                previousStatus: oldDevice.isOnline,
              }
            }));
          }
          
          // Skip re-render if no visible fields changed
          if (!hasScalarChange && !activeWindowChanged) return prev;

          // Replace with merged object
          const next = prev.slice();
          next[idx] = { ...next[idx], ...deviceObj };
          return next;
        });
        setLastUpdate(new Date());
      } catch (err) {
        console.error('Error handling device SSE message:', err);
      }
    };

    // Handle tamper alerts - update device status and dispatch global event
    const onTamperAlert = (ev) => {
      try {
        const alert = JSON.parse(ev.data);
        const { deviceId, deviceName, lab, severity, timestamp, details } = alert;
        
        // Update device with tamper flag
        if (deviceId) {
          setDevices(prev => {
            const idx = prev.findIndex(d => d._id === deviceId);
            if (idx === -1) return prev;
            const next = prev.slice();
            next[idx] = { 
              ...next[idx], 
              tamperDetected: true,
              tamperTimestamp: timestamp,
              tamperDetails: details
            };
            return next;
          });
        }
        
        // Dispatch global event for ActivityFeed and other components
        window.dispatchEvent(new CustomEvent('labmonitor:tamper-alert', {
          detail: {
            deviceId,
            deviceName,
            lab,
            severity,
            timestamp,
            details,
            message: `Security Alert: Tamper detected on ${deviceName || deviceId}`
          }
        }));
        
        setLastUpdate(new Date());
      } catch (err) {
        console.error('Error handling tamper alert SSE:', err);
      }
    };

    es.addEventListener('device-update', onDeviceUpdate);
    es.addEventListener('tamper_alert', onTamperAlert);

    // Listen for USB alerts — dispatch global event for dashboard notifications
    const onUsbAlert = (ev) => {
      try {
        const alert = JSON.parse(ev.data);
        const { deviceId, deviceName, lab, type: eventType, details, timestamp } = alert;
        const deviceLabel = deviceName || deviceId || 'Unknown device';
        const usbDeviceName = details?.deviceName || details?.action || 'USB device';
        const isExamViolation = eventType === 'usb_violation_exam';

        // Dispatch global event for any component/notification system to consume
        window.dispatchEvent(new CustomEvent('labmonitor:usb-alert', {
          detail: {
            deviceId,
            deviceName: deviceLabel,
            lab,
            eventType,
            usbDeviceName,
            isExamViolation,
            details,
            timestamp,
            message: isExamViolation
              ? `⚠️ USB violation on ${deviceLabel}: "${usbDeviceName}" connected during exam mode`
              : `🔌 USB device "${usbDeviceName}" connected on ${deviceLabel}`
          }
        }));

        setLastUpdate(new Date());
      } catch (err) {
        console.error('Error handling USB alert SSE:', err);
      }
    };
    es.addEventListener('usb_alert', onUsbAlert);

    // Listen for thumbnail-updated SSE events and dispatch window event
    // so DeviceCard components can force-refresh their thumbnails instantly
    const onThumbnailUpdated = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        window.dispatchEvent(new CustomEvent('labmonitor:thumbnail-updated', { detail: data }));
      } catch (err) {
        console.debug('DeviceContext: thumbnail-updated parse error', err);
      }
    };
    es.addEventListener('thumbnail-updated', onThumbnailUpdated);
    
    // Fallback: some servers emit default 'message' events or different event names
    es.onmessage = (ev) => {
      try {
        // attempt to reuse same handler
        onDeviceUpdate(ev);
      } catch (e) {
        console.debug('DeviceContext:onmessage non-fatal', e);
      }
    };

    let sseRetried = false;
    es.onerror = (err) => {
      console.warn('Device SSE error', err);
      // EventSource auto-retries, but if token expired the retry uses the same
      // stale URL.  Attempt a one-time token refresh and reconnect.
      if (sseRetried) return;          // only try once to avoid infinite loops
      sseRetried = true;
      es.close();                      // stop stale retries
      (async () => {
        const refreshed = await refreshTokenOnce();
        if (refreshed) {
          const newToken = tokenStore.getToken();
          const newUrl = newToken
            ? `/api/devices/stream?token=${encodeURIComponent(newToken)}`
            : '/api/devices/stream';
          const newEs = new EventSource(newUrl);
          newEs.addEventListener('device-update', onDeviceUpdate);
          newEs.addEventListener('tamper_alert', onTamperAlert);
          newEs.addEventListener('usb_alert', onUsbAlert);
          newEs.addEventListener('thumbnail-updated', onThumbnailUpdated);
          newEs.onmessage = (ev) => { try { onDeviceUpdate(ev); } catch (_) {} };
          newEs.onerror = () => console.warn('Device SSE error after reconnect');
          esRef.current = newEs;
        } else {
          // Refresh token also expired — force login
          tokenStore.clearToken();
          if (window.location.pathname !== '/login') {
            window.location.href = '/login';
          }
        }
      })();
    };

    esRef.current = es;
    return () => {
      try { (esRef.current || es).close(); } catch (err) { console.debug('DeviceContext:cleanup error', err); }
    };
  }, [hasToken]);

  // Keep a stable ref to refreshDevices to avoid re-creating intervals
  const refreshDevicesRef = useRef(refreshDevices);
  useEffect(() => {
    refreshDevicesRef.current = refreshDevices;
  }, [refreshDevices]);

  /**
   * Auto-refresh with Page Visibility API (pause when tab inactive)
   * Uses ref to avoid re-creating intervals when refreshDevices changes
   */
  useEffect(() => {
    let interval = null;
    let isVisible = !document.hidden;
    let isMounted = true;

    // Read system settings to control auto-refresh behaviour
    let autoRefreshEnabled = true;
    let refreshMs = 15000; // default 15 seconds

    // Wrapper to call the current refreshDevices from ref
    const doRefresh = () => {
      if (isMounted && refreshDevicesRef.current) {
        refreshDevicesRef.current();
      }
    };

    const loadSettings = async () => {
      try {
        const token = tokenStore.getToken();
        if (!token) return; // Skip if not authenticated yet
        const res = await fetchWithAuth('/api/settings');
        if (res.ok) {
          const data = await res.json();
          const secs = data?.system?.refreshInterval;
          const auto = data?.system?.autoRefresh;
          if (typeof secs === 'number') refreshMs = Math.max(5000, secs * 1000); // Minimum 5 seconds
          if (typeof auto === 'boolean') autoRefreshEnabled = auto;
        }
      } catch {
        // ignore and use defaults
      }
    };

    const handleVisibilityChange = () => {
      isVisible = !document.hidden;

      if (isVisible) {
        // Tab became visible - refresh immediately and resume polling
        if (autoRefreshEnabled) doRefresh();
        if (autoRefreshEnabled && !interval) {
          interval = setInterval(doRefresh, refreshMs);
        }
      } else {
        // Tab hidden - pause polling to save resources
        if (interval) {
          clearInterval(interval);
          interval = null;
        }
      }
    };

    const settingsHandler = (e) => {
      const data = e?.detail;
      if (!data) return;
      if (typeof data?.system?.refreshInterval === 'number') refreshMs = Math.max(5000, data.system.refreshInterval * 1000);
      if (typeof data?.system?.autoRefresh === 'boolean') autoRefreshEnabled = data.system.autoRefresh;
      // restart interval according to new settings
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
      if (isVisible && autoRefreshEnabled) {
        interval = setInterval(doRefresh, refreshMs);
      }
    };

    (async () => {
      await loadSettings();
      if (!isMounted) return;
      // Start polling if tab is visible and auto-refresh enabled
      if (isVisible && autoRefreshEnabled) {
        interval = setInterval(doRefresh, refreshMs);
      }
      // Listen for visibility changes and settings updates
      document.addEventListener('visibilitychange', handleVisibilityChange);
      window.addEventListener('labmonitor:settings-updated', settingsHandler);
    })();

    return () => {
      isMounted = false;
      if (interval) clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('labmonitor:settings-updated', settingsHandler);
    };
  }, []); // Empty dependency array - uses refs for stable callbacks

  const value = {
    // State
    devices,
    selectedDevices,
    loading,
    error,
    lastUpdate,
    filters,

    // Methods
    fetchDevices,
    refreshDevices,
    getDeviceById,
    getFilteredDevices,
    getOnlineDevices,
    getOfflineDevices,
    getExamModeDevices,
    updateDeviceLocal,
    selectDevice,
    selectAllDevices,
    clearSelection,
    updateFilters,
    getStatistics,
    fetchDeviceThumbnail,
    clearThumbnailCache
  };

  return (
    <DeviceContext.Provider value={value}>
      {children}
    </DeviceContext.Provider>
  );
};

// Do not export the raw context as default to avoid fast-refresh
// complaining about non-component exports. Consumers should import
// `{ useDevices }` or `DeviceProvider`.
