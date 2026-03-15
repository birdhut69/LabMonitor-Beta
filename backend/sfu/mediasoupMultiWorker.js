/**
 * Mediasoup Multi-Worker Manager
 * Distributes SFU workload across multiple CPU cores
 * Implements intelligent worker selection and load balancing
 */

const mediasoup = require('mediasoup');
const os = require('os');
const logger = require('../utils/logger');

class MediasoupMultiWorkerManager {
  constructor() {
    this.workers = [];
    this.workerIndex = 0;
    this.workerStats = new Map();
    this.routers = new Map();
    this.isInitialized = false;
    
    // Configuration
    this.config = {
      numWorkers: parseInt(process.env.MEDIASOUP_WORKERS) || os.cpus().length,
      minPort: parseInt(process.env.MEDIASOUP_MIN_PORT) || 10000,
      maxPort: parseInt(process.env.MEDIASOUP_MAX_PORT) || 10100,
      logLevel: process.env.MEDIASOUP_LOG_LEVEL || 'warn',
      logTags: ['info', 'ice', 'dtls', 'rtp', 'rtcp', 'rtx', 'bwe', 'score'],
      
      // WebRTC transport settings
      webRtcTransport: {
        listenIps: [
          {
            ip: process.env.MEDIASOUP_LISTEN_IP || '0.0.0.0',
            announcedIp: process.env.MEDIASOUP_ANNOUNCED_IP || null
          }
        ],
        initialAvailableOutgoingBitrate: 1000000,
        minimumAvailableOutgoingBitrate: 600000,
        maxSctpMessageSize: 262144,
        maxIncomingBitrate: 1500000
      },
      
      // Router media codecs
      mediaCodecs: [
        {
          kind: 'audio',
          mimeType: 'audio/opus',
          clockRate: 48000,
          channels: 2
        },
        {
          kind: 'video',
          mimeType: 'video/VP8',
          clockRate: 90000,
          parameters: {
            'x-google-start-bitrate': 1000
          }
        },
        {
          kind: 'video',
          mimeType: 'video/VP9',
          clockRate: 90000,
          parameters: {
            'profile-id': 2,
            'x-google-start-bitrate': 1000
          }
        },
        {
          kind: 'video',
          mimeType: 'video/H264',
          clockRate: 90000,
          parameters: {
            'packetization-mode': 1,
            'profile-level-id': '4d0032',
            'level-asymmetry-allowed': 1,
            'x-google-start-bitrate': 1000
          }
        }
      ]
    };
  }

  /**
   * Initialize all workers
   */
  async initialize() {
    if (this.isInitialized) {
      logger.warn('MediasoupMultiWorkerManager already initialized');
      return;
    }

    logger.info(`Initializing ${this.config.numWorkers} Mediasoup workers...`);
    
    const portsPerWorker = Math.floor(
      (this.config.maxPort - this.config.minPort) / this.config.numWorkers
    );

    for (let i = 0; i < this.config.numWorkers; i++) {
      const worker = await this.createWorker(i, portsPerWorker);
      if (worker) {
        this.workers.push(worker);
        this.workerStats.set(worker.pid, {
          pid: worker.pid,
          index: i,
          routers: 0,
          transports: 0,
          producers: 0,
          consumers: 0,
          cpuUsage: 0,
          lastUpdated: Date.now()
        });
      }
    }

    this.isInitialized = true;
    logger.info(`Successfully initialized ${this.workers.length} Mediasoup workers`);
    
    // Start periodic stats collection
    this.startStatsCollection();
  }

  /**
   * Create a single Mediasoup worker
   */
  async createWorker(index, portsPerWorker) {
    try {
      const rtcMinPort = this.config.minPort + (index * portsPerWorker);
      const rtcMaxPort = rtcMinPort + portsPerWorker - 1;

      const worker = await mediasoup.createWorker({
        logLevel: this.config.logLevel,
        logTags: this.config.logTags,
        rtcMinPort,
        rtcMaxPort
      });

      logger.info(`Created worker ${index + 1}/${this.config.numWorkers} (PID: ${worker.pid}, ports: ${rtcMinPort}-${rtcMaxPort})`);

      // Handle worker death
      worker.on('died', (error) => {
        logger.error(`Worker ${worker.pid} died:`, error);
        this.handleWorkerDeath(worker, index, portsPerWorker);
      });

      worker.observer.on('newrouter', (router) => {
        this.updateWorkerStats(worker.pid, 'routers', 1);
        router.observer.on('newtransport', () => {
          this.updateWorkerStats(worker.pid, 'transports', 1);
        });
      });

      return worker;
    } catch (error) {
      logger.error(`Failed to create worker ${index}:`, error);
      return null;
    }
  }

  /**
   * Handle worker death - attempt recovery
   */
  async handleWorkerDeath(deadWorker, index, portsPerWorker) {
    const workerIndex = this.workers.indexOf(deadWorker);
    if (workerIndex !== -1) {
      this.workers.splice(workerIndex, 1);
      this.workerStats.delete(deadWorker.pid);
    }

    // Clean up routers associated with this worker
    for (const [routerId, router] of this.routers) {
      if (router._worker === deadWorker) {
        this.routers.delete(routerId);
        logger.warn(`Removed router ${routerId} due to worker death`);
      }
    }

    // Attempt to create a replacement worker after delay
    setTimeout(async () => {
      try {
        const newWorker = await this.createWorker(index, portsPerWorker);
        if (newWorker) {
          this.workers.push(newWorker);
          this.workerStats.set(newWorker.pid, {
            pid: newWorker.pid,
            index,
            routers: 0,
            transports: 0,
            producers: 0,
            consumers: 0,
            cpuUsage: 0,
            lastUpdated: Date.now()
          });
          logger.info(`Replacement worker created (PID: ${newWorker.pid})`);
        }
      } catch (error) {
        logger.error('Failed to create replacement worker:', error);
      }
    }, 2000);
  }

  /**
   * Get the least loaded worker using round-robin with load awareness
   */
  getLeastLoadedWorker() {
    if (this.workers.length === 0) {
      throw new Error('No workers available');
    }

    // Simple round-robin for now
    const worker = this.workers[this.workerIndex];
    this.workerIndex = (this.workerIndex + 1) % this.workers.length;
    
    return worker;
  }

  /**
   * Get worker by load balancing strategy
   */
  getWorkerByStrategy(strategy = 'round-robin') {
    if (this.workers.length === 0) {
      throw new Error('No workers available');
    }

    switch (strategy) {
      case 'least-connections':
        return this.getWorkerWithLeastConnections();
      case 'cpu-aware':
        return this.getWorkerWithLowestCPU();
      case 'round-robin':
      default:
        return this.getLeastLoadedWorker();
    }
  }

  /**
   * Get worker with least connections (transports + consumers)
   */
  getWorkerWithLeastConnections() {
    let minLoad = Infinity;
    let selectedWorker = this.workers[0];

    for (const worker of this.workers) {
      const stats = this.workerStats.get(worker.pid);
      if (stats) {
        const load = stats.transports + stats.consumers;
        if (load < minLoad) {
          minLoad = load;
          selectedWorker = worker;
        }
      }
    }

    return selectedWorker;
  }

  /**
   * Get worker with lowest CPU usage
   */
  getWorkerWithLowestCPU() {
    let minCPU = Infinity;
    let selectedWorker = this.workers[0];

    for (const worker of this.workers) {
      const stats = this.workerStats.get(worker.pid);
      if (stats && stats.cpuUsage < minCPU) {
        minCPU = stats.cpuUsage;
        selectedWorker = worker;
      }
    }

    return selectedWorker;
  }

  /**
   * Create a router on a specific or least-loaded worker
   */
  async createRouter(routerId, workerPid = null) {
    let worker;
    
    if (workerPid) {
      worker = this.workers.find(w => w.pid === workerPid);
      if (!worker) {
        throw new Error(`Worker ${workerPid} not found`);
      }
    } else {
      worker = this.getLeastLoadedWorker();
    }

    const router = await worker.createRouter({
      mediaCodecs: this.config.mediaCodecs
    });

    // Store reference to worker
    router._worker = worker;
    router._id = routerId;
    
    this.routers.set(routerId, router);
    
    logger.info(`Created router ${routerId} on worker ${worker.pid}`);
    
    return router;
  }

  /**
   * Get or create a router by ID
   */
  async getOrCreateRouter(routerId) {
    if (this.routers.has(routerId)) {
      return this.routers.get(routerId);
    }
    return await this.createRouter(routerId);
  }

  /**
   * Close and remove a router
   */
  async closeRouter(routerId) {
    const router = this.routers.get(routerId);
    if (router) {
      router.close();
      this.routers.delete(routerId);
      this.updateWorkerStats(router._worker.pid, 'routers', -1);
      logger.info(`Closed router ${routerId}`);
    }
  }

  /**
   * Create a WebRTC transport on a router
   */
  async createWebRtcTransport(router, options = {}) {
    const transport = await router.createWebRtcTransport({
      ...this.config.webRtcTransport,
      enableUdp: true,
      enableTcp: true,
      preferUdp: true,
      ...options
    });

    this.updateWorkerStats(router._worker.pid, 'transports', 1);

    transport.on('close', () => {
      this.updateWorkerStats(router._worker.pid, 'transports', -1);
    });

    return transport;
  }

  /**
   * Update worker stats
   */
  updateWorkerStats(pid, field, delta) {
    const stats = this.workerStats.get(pid);
    if (stats) {
      stats[field] = (stats[field] || 0) + delta;
      stats.lastUpdated = Date.now();
    }
  }

  /**
   * Start periodic stats collection
   */
  startStatsCollection() {
    this.statsInterval = setInterval(async () => {
      for (const worker of this.workers) {
        try {
          const usage = await worker.getResourceUsage();
          const stats = this.workerStats.get(worker.pid);
          if (stats) {
            stats.cpuUsage = usage.ru_utime + usage.ru_stime;
            stats.lastUpdated = Date.now();
          }
        } catch (error) {
          // Worker might be dead
          logger.debug(`Failed to get stats for worker ${worker.pid}`);
        }
      }
    }, 10000); // Every 10 seconds
  }

  /**
   * Get all worker stats
   */
  getWorkerStats() {
    const stats = [];
    for (const [pid, workerStats] of this.workerStats) {
      stats.push({ ...workerStats });
    }
    return stats;
  }

  /**
   * Get overall manager stats
   */
  getStats() {
    let totalRouters = 0;
    let totalTransports = 0;
    let totalProducers = 0;
    let totalConsumers = 0;

    for (const stats of this.workerStats.values()) {
      totalRouters += stats.routers;
      totalTransports += stats.transports;
      totalProducers += stats.producers;
      totalConsumers += stats.consumers;
    }

    return {
      workers: this.workers.length,
      configuredWorkers: this.config.numWorkers,
      totalRouters,
      totalTransports,
      totalProducers,
      totalConsumers,
      portRange: `${this.config.minPort}-${this.config.maxPort}`,
      workerStats: this.getWorkerStats()
    };
  }

  /**
   * Health check
   */
  async healthCheck() {
    const healthy = this.workers.length > 0;
    
    return {
      healthy,
      workersActive: this.workers.length,
      workersConfigured: this.config.numWorkers,
      routers: this.routers.size
    };
  }

  /**
   * Graceful shutdown
   */
  async shutdown() {
    logger.info('Shutting down Mediasoup workers...');
    
    if (this.statsInterval) {
      clearInterval(this.statsInterval);
    }

    // Close all routers first
    for (const [routerId, router] of this.routers) {
      router.close();
    }
    this.routers.clear();

    // Close all workers
    for (const worker of this.workers) {
      worker.close();
    }
    this.workers = [];
    this.workerStats.clear();
    this.isInitialized = false;
    
    logger.info('Mediasoup workers shut down');
  }

  /**
   * Pipe a producer from one router to another (for scaling)
   */
  async pipeToRouter(producerId, sourceRouter, targetRouter) {
    try {
      const pipeTransportPair = await sourceRouter.pipeToRouter({
        producerId,
        router: targetRouter
      });
      
      logger.info(`Piped producer ${producerId} between routers`);
      
      return pipeTransportPair;
    } catch (error) {
      logger.error('Failed to pipe producer:', error);
      throw error;
    }
  }
}

module.exports = new MediasoupMultiWorkerManager();
