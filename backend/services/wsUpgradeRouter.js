// Centralized WebSocket upgrade router
const config = require('../config');

module.exports = function registerWsUpgradeHandler(server, { screenshotWSS, webrtcSignaling, broadcastWebSocketServer, webTerminalWSS, logger = console }) {
  if (!server || (!screenshotWSS && !webrtcSignaling && !broadcastWebSocketServer && !webTerminalWSS)) return;

  // Build allowed origins list for WebSocket Origin header validation
  const allowedWsOrigins = new Set([
    ...(config.SECURITY?.CORS_ORIGINS || []),
    config.cors?.origin,
    config.URLS?.FRONTEND_URL,
    config.URLS?.BACKEND_URL,
  ].filter(Boolean).map(o => o.replace(/\/$/, '')));

  server.on('upgrade', (req, socket, head) => {
    try {
      // --- WebSocket Origin validation (CSWSH protection) ---
      // Agents (Electron) send no Origin header so we allow that.
      // Browser connections MUST match our allowlist.
      const origin = req.headers.origin;
      if (origin && allowedWsOrigins.size > 0) {
        const allowAll = process.env.ALLOW_WS_ALL === 'true' || process.env.ALLOW_CORS_ALL === 'true' || process.env.LAN_TESTING === 'true';
        const isFileOrigin = origin.startsWith('file://'); // Electron/agent
        const normalizedOrigin = origin.replace(/\/$/, '');
        if (!allowAll && !isFileOrigin && !allowedWsOrigins.has(normalizedOrigin)) {
          logger.warn(`🚫 WebSocket upgrade rejected — Origin not allowed: ${origin}`);
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
      }

      logger.info(`🔌 WebSocket upgrade request: ${req.url}`);

      let pathname = req.url;
      try {
        const parsed = new URL(req.url);
        pathname = parsed.pathname;
      } catch (e) {
        pathname = req.url.split('?')[0];
      }

      if (pathname === '/ws' || req.url.startsWith('/ws?') || pathname === '/ws') {
        // Route to screenshot WebSocket server
        if (!screenshotWSS || !screenshotWSS.wss) {
          logger.warn('Screenshot WSS not available for upgrade');
          socket.destroy();
          return;
        }
        screenshotWSS.wss.handleUpgrade(req, socket, head, (ws) => {
          screenshotWSS.wss.emit('connection', ws, req);
        });
        return;
      }

      // Route /broadcast to BroadcastWebSocketServer for screen streaming
      if (pathname === '/broadcast' && broadcastWebSocketServer) {
        if (!broadcastWebSocketServer.wss) {
          logger.warn('Broadcast WSS not available for upgrade');
          socket.destroy();
          return;
        }
        logger.info(`📺 Routing to Broadcast WebSocket server: ${pathname}`);
        broadcastWebSocketServer.wss.handleUpgrade(req, socket, head, (ws) => {
          broadcastWebSocketServer.wss.emit('connection', ws, req);
        });
        return;
      }

      // Route /webrtc-signal to WebRTC signaling server
      if (pathname === '/webrtc-signal') {
        logger.info(`📡 Routing to WebRTC signaling server: ${pathname}`);
        webrtcSignaling.wss.handleUpgrade(req, socket, head, (ws) => {
          webrtcSignaling.wss.emit('connection', ws, req);
        });
        return;
      }

      // Route /terminal to WebTerminal service
      if (pathname === '/terminal' && webTerminalWSS) {
        if (!webTerminalWSS.wss) {
          logger.warn('WebTerminal WSS not available for upgrade');
          socket.destroy();
          return;
        }
        logger.info(`🖥️ Routing to WebTerminal server: ${pathname}`);
        webTerminalWSS.wss.handleUpgrade(req, socket, head, (ws) => {
          webTerminalWSS.wss.emit('connection', ws, req);
        });
        return;
      }

      logger.warn(`❌ Invalid WebSocket path: ${req.url}`);
      socket.destroy();
    } catch (err) {
      try { logger.error('WebSocket upgrade handler error', err); } catch (e) {}
      try { socket.destroy(); } catch (e) {}
    }
  });
};
