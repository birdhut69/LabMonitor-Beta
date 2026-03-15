/**
 * Monitoring Module
 * 
 * Gathers system telemetry: CPU, memory, disk, network, running processes.
 * Used by the heartbeat/status reporting loop in main.js.
 * 
 * @module modules/monitoring
 */

const os = require('os');

let si = null; // systeminformation (optional heavy dependency)
try {
  si = require('systeminformation');
} catch {
  // Not available — fallback to os module only
}

/**
 * Initialize monitoring module.
 * @param {Object} ctx - AgentContext (currently unused, reserved for future)
 */
function init(ctx) {
  ctx.logToFile('Monitoring module initialized');
}

/**
 * Get CPU usage percentage (averaged across cores).
 * @returns {Promise<number>} CPU usage 0-100
 */
async function getCpuUsage() {
  if (si) {
    try {
      const load = await si.currentLoad();
      return Math.round(load.currentLoad * 100) / 100;
    } catch { /* fall through */ }
  }
  // Fallback: sample os.cpus() over 500ms
  return new Promise((resolve) => {
    const start = os.cpus();
    setTimeout(() => {
      const end = os.cpus();
      let idleDiff = 0;
      let totalDiff = 0;
      for (let i = 0; i < start.length; i++) {
        const startTotal = Object.values(start[i].times).reduce((a, b) => a + b, 0);
        const endTotal = Object.values(end[i].times).reduce((a, b) => a + b, 0);
        idleDiff += end[i].times.idle - start[i].times.idle;
        totalDiff += endTotal - startTotal;
      }
      resolve(totalDiff > 0 ? Math.round((1 - idleDiff / totalDiff) * 10000) / 100 : 0);
    }, 500);
  });
}

/**
 * Get memory usage percentage.
 * @returns {{ total: number, used: number, percent: number }}
 */
function getMemoryUsage() {
  const total = os.totalmem();
  const free = os.freemem();
  const used = total - free;
  return {
    total: Math.round(total / (1024 * 1024)),          // MB
    used: Math.round(used / (1024 * 1024)),             // MB
    percent: Math.round((used / total) * 10000) / 100,  // 0-100
  };
}

/**
 * Get disk usage for the root/system partition.
 * @returns {Promise<{ total: number, used: number, percent: number } | null>}
 */
async function getDiskUsage() {
  if (!si) return null;
  try {
    const disks = await si.fsSize();
    const root = disks.find((d) => d.mount === '/' || d.mount === 'C:\\' || d.mount === 'C:' || /^[A-Z]:\\?$/i.test(d.mount)) || disks[0];
    if (!root) return null;
    return {
      total: Math.round(root.size / (1024 * 1024 * 1024)),       // GB
      used: Math.round(root.used / (1024 * 1024 * 1024)),        // GB
      percent: Math.round(root.use * 100) / 100,
    };
  } catch {
    return null;
  }
}

/**
 * Get network interfaces (IP addresses).
 * @returns {Array<{ iface: string, ip4: string, mac: string }>}
 */
function getNetworkInterfaces() {
  const ifaces = os.networkInterfaces();
  const results = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        results.push({ iface: name, ip4: addr.address, mac: addr.mac });
      }
    }
  }
  return results;
}

/**
 * Get running process list (top N by CPU).
 * @param {number} topN - Max number of processes to return
 * @returns {Promise<Array<{ name: string, pid: number, cpu: number, mem: number }>>}
 */
async function getProcessList(topN = 20) {
  if (!si) return [];
  try {
    const procs = await si.processes();
    return procs.list
      .sort((a, b) => (b.cpu || 0) - (a.cpu || 0))
      .slice(0, topN)
      .map((p) => ({
        name: p.name,
        pid: p.pid,
        cpu: Math.round((p.cpu || 0) * 100) / 100,
        mem: Math.round((p.mem || 0) * 100) / 100,
      }));
  } catch {
    return [];
  }
}

/**
 * Collect full system snapshot for heartbeat reporting.
 * @returns {Promise<Object>}
 */
async function collectSystemSnapshot() {
  const [cpu, disk, processes] = await Promise.all([
    getCpuUsage(),
    getDiskUsage(),
    getProcessList(),
  ]);

  return {
    cpu,
    memory: getMemoryUsage(),
    disk,
    network: getNetworkInterfaces(),
    processes,
    hostname: os.hostname(),
    platform: os.platform(),
    arch: os.arch(),
    uptime: Math.round(os.uptime()),
  };
}

module.exports = {
  init,
  getCpuUsage,
  getMemoryUsage,
  getDiskUsage,
  getNetworkInterfaces,
  getProcessList,
  collectSystemSnapshot,
};
