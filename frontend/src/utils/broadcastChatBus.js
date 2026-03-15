/**
 * Broadcast Chat Bus — Global singleton for sharing broadcast chat
 * between BroadcastModal and PrivacyShield (or any other component).
 *
 * BroadcastModal registers its WS-based send function and pushes incoming
 * messages. PrivacyShield (or other overlays) subscribe to receive messages
 * and can send messages through the bus.
 *
 * Usage:
 *   import broadcastChatBus from '../utils/broadcastChatBus';
 *   broadcastChatBus.subscribe(msg => { ... });
 *   broadcastChatBus.send('Hello students!');
 *   broadcastChatBus.setActive(true);
 */

const _listeners = new Set();     // chat message listeners
const _statusListeners = new Set(); // active/inactive status listeners
let _sendFn = null;               // registered by BroadcastModal
let _active = false;
let _messages = [];               // rolling history (last 100)

const broadcastChatBus = {
  /** Register the WS send function (called by BroadcastModal when connected) */
  registerSender(fn) {
    _sendFn = fn;
  },

  /** Unregister sender (called by BroadcastModal on disconnect/stop) */
  unregisterSender() {
    _sendFn = null;
  },

  /** Send a chat message (called by PrivacyShield or any component) */
  send(text, senderName = 'Teacher') {
    if (_sendFn && typeof _sendFn === 'function') {
      _sendFn(text, senderName);
      return true;
    }
    return false;
  },

  /** Push an incoming message (called by BroadcastModal on WS receive) */
  pushMessage(msg) {
    _messages = [..._messages.slice(-99), msg];
    _listeners.forEach(fn => { try { fn(msg); } catch (e) { /* ignore */ } });
  },

  /** Subscribe to incoming chat messages */
  subscribe(fn) {
    _listeners.add(fn);
    return () => _listeners.delete(fn);
  },

  /** Get recent message history */
  getHistory() {
    return [..._messages];
  },

  /** Set broadcast active status */
  setActive(active) {
    _active = active;
    if (!active) {
      _messages = [];
      _sendFn = null;
    }
    _statusListeners.forEach(fn => { try { fn(active); } catch (e) { /* ignore */ } });
  },

  /** Subscribe to active status changes */
  onStatusChange(fn) {
    _statusListeners.add(fn);
    return () => _statusListeners.delete(fn);
  },

  /** Check if broadcast chat is active */
  isActive() {
    return _active;
  },
};

export default broadcastChatBus;
