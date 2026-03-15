/**
 * Device status utility functions.
 * Extracted from VirtualizedDeviceGrid.jsx to avoid mixing static
 * imports with React.lazy() dynamic imports of that component.
 */

// Time threshold for stale device detection (5 minutes)
export const STALE_THRESHOLD_MS = 5 * 60 * 1000;

/**
 * Check if a device's lastSeen is stale
 */
export function isDeviceStale(device) {
  if (!device.lastSeen) return true;
  const lastSeenTime = new Date(device.lastSeen).getTime();
  return Date.now() - lastSeenTime > STALE_THRESHOLD_MS;
}

/**
 * Calculate real online status based on lastSeen
 */
export function getRealOnlineStatus(device) {
  if (!device.isOnline) return false;
  return !isDeviceStale(device);
}

/**
 * Format time ago for display
 */
export function friendlyTimeAgo(dateString) {
  if (!dateString) return 'Never';
  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now - date;
  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHour = Math.floor(diffMin / 60);
  const diffDay = Math.floor(diffHour / 24);

  if (diffSec < 60) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHour < 24) return `${diffHour}h ago`;
  return `${diffDay}d ago`;
}
