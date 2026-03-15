// Wrapper to expose mediasoup-client to window in browser context
// This file loads the mediasoup-client module and exposes it globally
(function() {
  try {
    // Try to load mediasoup-client
    const mediasoup = require('mediasoup-client');
    window.mediasoupClient = mediasoup;
    console.log('✅ mediasoup-client loaded and exposed to window');
  } catch (err) {
    console.error('❌ Failed to load mediasoup-client:', err);
    window.mediasoupClient = null;
  }
})();
