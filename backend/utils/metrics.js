const client = require('prom-client');

client.collectDefaultMetrics({ timeout: 5000 });

const wsConnections = new client.Gauge({ name: 'labmonitor_ws_connections', help: 'Active WS connections' });
const commandsPublished = new client.Counter({ name: 'labmonitor_commands_published_total', help: 'Total commands published' });
const commandsCompleted = new client.Counter({ name: 'labmonitor_commands_completed_total', help: 'Total commands completed' });
const commandsFailed = new client.Counter({ name: 'labmonitor_commands_failed_total', help: 'Total commands failed' });
// Count of screenshots uploaded (either via WS direct upload or via presigned PUT completion)
const screenshotsUploaded = new client.Counter({ name: 'labmonitor_screenshots_uploaded_total', help: 'Total screenshots uploaded' });

// Socket.IO Redis adapter metrics
const adapterReconnectsTotal = new client.Counter({ name: 'labmonitor_adapter_reconnects_total', help: 'Total adapter reconfiguration attempts' });
const adapterFailuresTotal = new client.Counter({ name: 'labmonitor_adapter_failures_total', help: 'Total adapter configuration failures' });

// Redis connection state: 1 when connected, 0 when disconnected or not configured
const redisConnected = new client.Gauge({ name: 'labmonitor_redis_connected', help: 'Redis connection state (1=connected,0=disconnected)' });
// Gauge to indicate whether an admin device for a lab is online (labels: lab)
let labAdminUp = null;

try {
	labAdminUp = new client.Gauge({ name: 'labmonitor_lab_admin_up', help: 'Admin device online (1=yes,0=no)', labelNames: ['lab'] });
} catch (e) {
	// It's safe to ignore failures to create the gauge in environments where prom-client is limited
}

module.exports = { client, wsConnections, commandsPublished, commandsCompleted, commandsFailed, screenshotsUploaded, redisConnected, adapterReconnectsTotal, adapterFailuresTotal, labAdminUp };
