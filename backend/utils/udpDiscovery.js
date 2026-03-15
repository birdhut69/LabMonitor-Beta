/**
 * UDP LAN Discovery broadcaster
 * Broadcasts server presence on UDP port 41234 every 5 seconds so agents
 * on the same network can auto-configure their backend URL without manual setup.
 *
 * Agents listen on this port and update their stored backendUrl when they
 * receive a valid broadcast packet.
 *
 * Protocol: JSON payload { type: 'labmonitor-server', url: 'http://ip:port', version }
 */

const dgram = require('dgram');
const os = require('os');
const logger = require('./logger');

const DISCOVERY_PORT = parseInt(process.env.UDP_DISCOVERY_PORT || '41234', 10);
const BROADCAST_INTERVAL_MS = 5000;
const BACKEND_PORT = parseInt(process.env.PORT || '4000', 10);

let socket = null;
let intervalHandle = null;

/**
 * Get all non-loopback IPv4 addresses of this machine.
 */
function getLocalIps() {
  const ips = [];
  try {
    const nets = os.networkInterfaces();
    for (const addrs of Object.values(nets)) {
      for (const addr of addrs) {
        if (addr.family === 'IPv4' && !addr.internal) {
          ips.push(addr.address);
        }
      }
    }
  } catch (_) {}
  return ips;
}

/**
 * Start broadcasting server presence via UDP.
 * Call once at startup from index.js.
 */
function startBroadcasting() {
  if (socket) return; // already started

  socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

  socket.on('error', (err) => {
    logger.warn({ err: err.message }, '[UDP Discovery] Socket error — broadcasting disabled');
    stopBroadcasting();
  });

  socket.bind(0, () => {
    try {
      socket.setBroadcast(true);
    } catch (e) {
      logger.warn('[UDP Discovery] setBroadcast failed — LAN discovery may not work on this OS');
    }

    const ips = getLocalIps();
    const primaryIp = ips[0] || '127.0.0.1';
    const useHttps = process.env.FORCE_HTTPS === 'true';
    const protocol = useHttps ? 'https' : 'http';
    const serverUrl = `${protocol}://${primaryIp}:${BACKEND_PORT}`;

    const payload = JSON.stringify({
      type: 'labmonitor-server',
      url: serverUrl,
      ips,
      port: BACKEND_PORT,
      version: process.env.npm_package_version || '1.0.0',
    });
    const msg = Buffer.from(payload);

    const sendBroadcast = () => {
      if (!socket) return;
      try {
        socket.send(msg, 0, msg.length, DISCOVERY_PORT, '255.255.255.255', (err) => {
          if (err) logger.debug({ err: err.message }, '[UDP Discovery] send error');
        });
      } catch (e) {
        logger.debug('[UDP Discovery] send threw', e && e.message);
      }
    };

    sendBroadcast(); // send immediately
    intervalHandle = setInterval(sendBroadcast, BROADCAST_INTERVAL_MS);
    logger.info(`[UDP Discovery] Broadcasting presence on UDP port ${DISCOVERY_PORT} as ${serverUrl}`);
  });
}

/**
 * Stop broadcasting and close the socket.
 */
function stopBroadcasting() {
  if (intervalHandle) { clearInterval(intervalHandle); intervalHandle = null; }
  if (socket) { try { socket.close(); } catch (_) {} socket = null; }
}

module.exports = { startBroadcasting, stopBroadcasting };
