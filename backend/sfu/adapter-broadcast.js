/**
 * SFU Broadcast Adapter
 * 
 * Provides a programmatic bridge between the broadcast controller and the
 * Mediasoup SFU server. When the SFU is running in-process, this adapter
 * can directly interact with the SFU's room/router state. When running
 * externally, clients connect directly to the SFU via Socket.IO.
 */

const logger = require('../utils/logger');

// Reference to in-process SFU state (set by server.js when running embedded)
let sfuInstance = null;

/**
 * Register the in-process SFU instance for direct access.
 * Called by sfu/server.js when SFU runs in the same process.
 */
function registerSfuInstance(instance) {
  sfuInstance = instance;
  logger.info('SFU adapter: registered in-process SFU instance');
}

/**
 * Check if SFU is available (either in-process or external)
 */
function isAvailable() {
  return !!sfuInstance;
}

/**
 * Accept a publisher (teacher) into a broadcast room.
 * Creates or retrieves the Mediasoup router for the room and returns
 * the RTP capabilities needed for the teacher to create a producer transport.
 * 
 * @param {Object} publisherInfo
 * @param {string} publisherInfo.roomId - Room/broadcast identifier
 * @param {string} publisherInfo.broadcastId - Broadcast session ID
 * @param {string} [publisherInfo.teacherId] - Teacher user ID
 * @returns {Object} { ok, routerRtpCapabilities, roomId }
 */
async function acceptPublisher(publisherInfo) {
  const { roomId, broadcastId, teacherId } = publisherInfo;

  if (!sfuInstance) {
    logger.warn('SFU adapter: no SFU instance registered, broadcast will rely on direct client-SFU connection');
    return {
      ok: true,
      direct: true,
      note: 'No in-process SFU — clients should connect directly to SFU server',
      roomId: roomId || broadcastId
    };
  }

  try {
    const { rooms, workerPool, config: sfuConfig } = sfuInstance;

    // Check if room already exists
    let room = rooms?.get(roomId);

    if (!room && workerPool && sfuConfig) {
      // Create a new room with a mediasoup router
      const workerIndex = Math.floor(Math.random() * workerPool.length);
      const worker = workerPool[workerIndex];
      const router = await worker.createRouter({
        mediaCodecs: sfuConfig.mediasoup.routerOptions.mediaCodecs
      });

      room = {
        router,
        producer: null,
        producerTransport: null,
        consumers: new Map()
      };
      rooms.set(roomId, room);

      logger.info(`SFU adapter: created room ${roomId} for broadcast ${broadcastId}`);
    }

    if (!room || !room.router) {
      return { ok: false, error: 'Failed to create or find SFU room' };
    }

    return {
      ok: true,
      roomId,
      broadcastId,
      routerRtpCapabilities: room.router.rtpCapabilities,
      hasProducer: !!room.producer
    };
  } catch (error) {
    logger.error('SFU adapter: acceptPublisher error:', error);
    return { ok: false, error: error.message };
  }
}

/**
 * Get the status of a broadcast room on the SFU
 */
async function getRoomStatus(roomId) {
  if (!sfuInstance || !sfuInstance.rooms) {
    return { exists: false, available: false };
  }

  const room = sfuInstance.rooms.get(roomId);
  if (!room) {
    return { exists: false, available: true };
  }

  return {
    exists: true,
    available: true,
    hasProducer: !!room.producer,
    consumerCount: room.consumers ? room.consumers.size : 0,
    routerRtpCapabilities: room.router?.rtpCapabilities
  };
}

/**
 * Close a broadcast room on the SFU, cleaning up all transports and consumers.
 */
async function closeRoom(roomId) {
  if (!sfuInstance || !sfuInstance.rooms) {
    return { ok: true, note: 'No SFU instance — nothing to close' };
  }

  const room = sfuInstance.rooms.get(roomId);
  if (!room) {
    return { ok: true, note: 'Room not found' };
  }

  try {
    // Close all consumers
    if (room.consumers) {
      for (const [, consumerData] of room.consumers) {
        if (consumerData.consumer && !consumerData.consumer.closed) {
          consumerData.consumer.close();
        }
        if (consumerData.transport && !consumerData.transport.closed) {
          consumerData.transport.close();
        }
      }
    }

    // Close producer
    if (room.producer && !room.producer.closed) {
      room.producer.close();
    }
    if (room.producerTransport && !room.producerTransport.closed) {
      room.producerTransport.close();
    }

    // Close router
    if (room.router && !room.router.closed) {
      room.router.close();
    }

    sfuInstance.rooms.delete(roomId);
    logger.info(`SFU adapter: closed room ${roomId}`);

    return { ok: true, roomId };
  } catch (error) {
    logger.error(`SFU adapter: closeRoom error for ${roomId}:`, error);
    return { ok: false, error: error.message };
  }
}

module.exports = {
  registerSfuInstance,
  isAvailable,
  acceptPublisher,
  getRoomStatus,
  closeRoom
};
