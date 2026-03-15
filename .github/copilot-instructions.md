# LabMonitor AI Coding Agent Instructions

## Project Overview

LabMonitor is a **cross-platform lab management system** for monitoring and controlling 100+ devices in educational/enterprise labs. The system consists of:
- **Backend** (`backend/`): Node.js/Express API + WebSocket server + Mediasoup SFU for broadcasts
- **Frontend** (`frontend/`): React + Vite + Material-UI dashboard
- **Agent** (`labmonitor-agent-app/`): Electron desktop agent running on student/lab machines

**Key Architecture Characteristics:**
- Real-time WebSocket communication for device control and screen viewing
- MongoDB for persistence, optional Redis pub/sub for multi-instance deployments
- Mediasoup SFU (`backend/sfu/`) for view-only screen broadcasts (teacher → students)
- PM2 cluster mode support for scaling to 150+ concurrent connections

## Critical File Paths & Entry Points

- **Backend main**: [backend/index.js](backend/index.js) - Express server setup with WebSocket initialization
- **WebSocket server**: [backend/websocket-server.js](backend/websocket-server.js) - Device gateway for commands and screenshots
- **Config**: [backend/config/index.js](backend/config/index.js) - Centralized environment variables (uses `required()` helper for validation)
- **Shared config**: [labmonitor.config.js](labmonitor.config.js) - Cross-platform config for both backend and agent
- **Frontend entry**: [frontend/src/main.jsx](frontend/src/main.jsx) → [frontend/src/App.jsx](frontend/src/App.jsx)
- **PM2 config**: [backend/ecosystem.config.js](backend/ecosystem.config.js) - Production cluster settings

## Development Workflows

### Starting Services (Development)

From **monorepo root**:
```bash
# Backend + Frontend together
npm run dev:both

# Or separately:
npm run dev:backend   # Runs on localhost:4000
npm run dev:frontend  # Runs on localhost:5173 (Vite)
```

From **backend/** directory:
```bash
npm run dev           # nodemon for hot reload
npm start             # Production mode
npm run pm2:start     # PM2 cluster mode (recommended for production)
```

### Testing

**Backend tests** ([backend/test/](backend/test/)):
```bash
cd backend
npm run test              # All tests with Jest
npm run test:unit         # Unit tests only
npm run test:integration  # Integration tests
npm run test:coverage     # Generate coverage report
```

**Test structure**:
- `test/unit/` - Isolated unit tests
- `test/integration/` - Database + service integration
- `test/e2e/` - Full stack tests
- Uses `mongodb-memory-server` for isolated test DB
- Coverage thresholds: 80% lines, 75% functions (see [backend/jest.config.js](backend/jest.config.js))

### Database Operations

**Migrations** (migrate-mongo):
```bash
cd backend
npm run migrate:up       # Apply pending migrations
npm run migrate:status   # Check migration state
npm run migrate:create <name>  # Create new migration
```

**Seeding**:
```bash
npm run seed  # Creates default admin user (username: admin, password: admin)
```

### Docker Compose

**Development stack** ([docker-compose.dev.yml](docker-compose.dev.yml)):
```bash
docker compose -f docker-compose.dev.yml up
# Includes: mongo, backend, frontend
```

**Multi-node Redis demo** ([backend/dev/docker-compose.redis.yml](backend/dev/docker-compose.redis.yml)):
```bash
cd backend/dev
docker compose -f docker-compose.redis.yml up --build
node crossnode-demo.js  # Test cross-node command delivery
```

## Code Patterns & Conventions

### WebSocket Architecture

The backend uses **two WebSocket servers**:

1. **Agent Gateway** ([backend/websocket-server.js](backend/websocket-server.js)): 
   - Handles device connections, command delivery, screenshot streaming
   - Uses token-based auth via `validateWsToken()` from [backend/utils/auth.js](backend/utils/auth.js)
   - Supports Redis pub/sub for cross-node delivery when `REDIS_URL` is set
   - Connection limits: `MAX_CONNECTIONS_PER_DEVICE = 5`, `MAX_TOTAL_CONNECTIONS = 500`
   - Heartbeat: 30s ping/pong to detect stale connections

2. **Broadcast WebSocket** ([backend/broadcast-websocket-server.js](backend/broadcast-websocket-server.js)):
   - Separate server for teacher broadcasts and SFU signaling
   - Works with Mediasoup SFU in [backend/sfu/](backend/sfu/)
   - Uses distributed locks when `BROADCAST_LOCK_DISTRIBUTED=true` (requires Redis)

**WebSocket upgrade routing** is centralized in [backend/services/wsUpgradeRouter.js](backend/services/wsUpgradeRouter.js).

### Redis Pub/Sub Pattern

**Optional dependency** - backend gracefully degrades without Redis:
- [backend/utils/redisPubSub.js](backend/utils/redisPubSub.js) exports `initRedis()`, `publishToDevice()`, `emitter`
- When `REDIS_URL` is set, enables cross-node command delivery and broadcast coordination
- Falls back to single-instance in-memory delivery when Redis is unavailable
- Always check `isReady()` before using Redis features

**Example usage**:
```javascript
const { publishToDevice, isReady } = require('./utils/redisPubSub');
if (isReady()) {
  await publishToDevice(deviceId, command);
} else {
  // Fallback to local WebSocket delivery
}
```

### Performance Optimizations

**Key patterns for 100+ devices** (see [PERFORMANCE_OPTIMIZATION.md](PERFORMANCE_OPTIMIZATION.md)):

1. **Database queries**: Always use `.lean()` for read-only data (40% faster), `.select()` to limit fields
2. **Message batching**: [backend/utils/messageBatcher.js](backend/utils/messageBatcher.js) - batches status updates (500ms window, 100 msg max)
3. **API caching**: [backend/routes/devices.js](backend/routes/devices.js) uses `MemoryCache` (5s TTL) and request deduplication
4. **React optimization**: `React.memo` for DeviceCard in [frontend/src/pages/DashboardShell.jsx](frontend/src/pages/DashboardShell.jsx)
5. **Indexes**: Compound indexes defined in models, e.g., `{ isOnline: 1, lastSeen: -1 }` in [backend/models/Device.js](backend/models/Device.js)

### Error Handling & Logging

**Logger** ([backend/utils/logger.js](backend/utils/logger.js)):
- Winston-based structured logging
- Environment-aware: console in dev, file + rotation in production
- Cross-platform safe (strips emojis on Windows)

**Global error handlers** ([backend/index.js](backend/index.js)):
```javascript
process.on('unhandledRejection', ...)  // Logs but doesn't crash
process.on('uncaughtException', ...)   // Graceful shutdown in production
```

**Environment validation** ([backend/utils/envValidator.js](backend/utils/envValidator.js)):
- Runs at startup to validate required env vars
- Fail-fast in production (`exitOnError: true`)
- Warns in development

### Security Middleware

Applied in [backend/index.js](backend/index.js):
- `helmet()` - Security headers
- `express-rate-limit` - API rate limiting (200 req/min per IP)
- `express-mongo-sanitize` - NoSQL injection protection
- `hpp` - HTTP parameter pollution protection
- JWT auth with refresh tokens ([backend/models/RefreshToken.js](backend/models/RefreshToken.js))
- Optional 2FA with TOTP ([backend/services/mfaService.js](backend/services/mfaService.js))

### Model Schemas

All models in [backend/models/](backend/models/):
- **Device**: `deviceId`, `name`, `ip`, `lab`, `status`, `isOnline`, `cpu`, `memory`, `examMode`, etc.
- **User**: `username`, `email`, `passwordHash`, `role` (admin/assistant/superadmin), `mfaEnabled`
- **Command**: `deviceId`, `type`, `status` (pending/delivered/acknowledged/failed), `retryCount`
- **Screenshot**: `deviceId`, `imageData` (Buffer), `timestamp`, `autoDeleted`
- **Broadcast**: `teacherId`, `roomId`, `sfuServerId`, `status`, `viewerCount`

**Test mode**: Most models have relaxed validation when `NODE_ENV === 'test'` to allow test fixtures

## Common Tasks

### Adding a New API Route

1. Create route file in [backend/routes/](backend/routes/), export Express router
2. Register in [backend/index.js](backend/index.js):
   ```javascript
   app.use('/api/myroute', require('./routes/myroute'));
   ```
3. Add authentication middleware if needed:
   ```javascript
   const { authenticate, requireRole } = require('../middleware/auth');
   router.get('/admin-only', authenticate, requireRole('admin'), handler);
   ```
4. Write tests in [backend/test/](backend/test/)

### Adding a New Device Command Type

1. Update command validation in [backend/controllers/CommandService.js](backend/controllers/CommandService.js)
2. Handle in agent (not in this repo, but coordinate with agent logic)
3. Update [API_DOCUMENTATION.md](API_DOCUMENTATION.md) if externally facing
4. Test with [backend/test/e2eCommandDelivery.test.js](backend/test/e2eCommandDelivery.test.js)

### Broadcasting / SFU Changes

- SFU server code in [backend/sfu/server.js](backend/sfu/server.js)
- Mediasoup worker/router setup uses UDP ports 10000-10100 (configurable)
- Frontend uses `mediasoup-client` to consume teacher stream
- Always test with local TURN/STUN server ([deploy/coturn/](deploy/coturn/)) for NAT traversal
- See [BROADCAST_ARCHITECTURE.md](BROADCAST_ARCHITECTURE.md) for detailed flow

### Scaling to Multi-Instance

1. **Set up Redis**: Provide `REDIS_URL` env var
2. **Configure PM2**: Use [backend/ecosystem.config.js](backend/ecosystem.config.js) with `instances: 'max'`
3. **Enable distributed locks**: `BROADCAST_LOCK_DISTRIBUTED=true` for SFU coordination
4. **Use sticky sessions**: Nginx config in [backend/nginx/](backend/nginx/) for WebSocket affinity
5. **Health checks**: Monitor via `/api/health` endpoint

## Environment Variables

**Required in production** (see [backend/config/index.js](backend/config/index.js)):
- `JWT_SECRET` - Token signing secret (min 32 chars)
- `MONGODB_URI` - MongoDB connection string
- `NODE_ENV=production`

**Optional but recommended**:
- `REDIS_URL` - For multi-instance pub/sub (format: `redis://host:6379`)
- `SENTRY_DSN` - Error tracking
- `SCREENSHOT_RETENTION_MS` - Auto-delete screenshots (default: 24h)
- `PM2_INSTANCES` - Override PM2 instance count (default: 'max')

**Development defaults** are safe but insecure - always regenerate secrets before production.

## Testing Philosophy

- **Unit tests** mock external dependencies (DB, Redis, WebSocket)
- **Integration tests** use `mongodb-memory-server` for real DB operations
- **E2E tests** spin up full server and test HTTP/WebSocket flows
- Always run `npm run test` before pushing to catch regressions
- Use `--detectOpenHandles` in Jest to find connection leaks

## Documentation References

- [QUICK_START.md](QUICK_START.md) - Setup script and initial deployment
- [API_DOCUMENTATION.md](API_DOCUMENTATION.md) - Full REST API reference
- [PERFORMANCE_OPTIMIZATION.md](PERFORMANCE_OPTIMIZATION.md) - Scaling patterns and benchmarks
- [BROADCAST_ARCHITECTURE.md](BROADCAST_ARCHITECTURE.md) - SFU and WebRTC broadcast flow (if exists)
- [backend/README.md](backend/README.md) - Backend-specific dev notes
- [labmonitor-agent-app/README.md](labmonitor-agent-app/README.md) - Electron agent build instructions

## When You Don't Know Something

1. **Search codebase**: Use semantic search for similar patterns before inventing new ones
2. **Check documentation**: READMEs in subdirectories often have detailed setup notes
3. **Look at tests**: Test files in [backend/test/](backend/test/) show real usage examples
4. **Read configs**: [backend/config/index.js](backend/config/index.js) and [labmonitor.config.js](labmonitor.config.js) document most tunables
5. **Check recent changes**: This is an active project - patterns evolve, so check file timestamps

## Don't

- **Don't skip validation**: Use [backend/utils/validation.js](backend/utils/validation.js) or express-validator
- **Don't assume Redis is available**: Always check `isReady()` from redisPubSub
- **Don't block the event loop**: Use `setImmediate()` or worker threads for CPU-heavy tasks
- **Don't hardcode URLs**: Use environment variables via [backend/config/index.js](backend/config/index.js)
- **Don't bypass authentication**: Even for "internal" routes, use `authenticate` middleware
- **Don't modify models without migrations**: Use `migrate-mongo` to version schema changes
