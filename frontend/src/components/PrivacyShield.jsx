import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Box, Typography, Fade, Chip, IconButton, Tooltip, Badge, TextField, Paper, Slide } from '@mui/material';
import {
  School as SchoolIcon,
  Visibility as VisibilityIcon,
  VisibilityOff as VisibilityOffIcon,
  Chat as ChatIcon,
  Close as CloseIcon,
  Send as SendIcon,
  Shield as ShieldIcon,
} from '@mui/icons-material';
import broadcastChatBus from '../utils/broadcastChatBus';
import { privacyShield } from '../utils/privacyShieldBus';

/**
 * Global event bus for programmatic control of the Privacy Shield.
 * 
 * Usage from any component:
 *   import { privacyShield } from '../components/PrivacyShield';
 *   privacyShield.activate();    // show overlay
 *   privacyShield.deactivate();  // hide overlay
 *   privacyShield.toggle();      // toggle
 */
// privacyShield event bus lives in ../utils/privacyShieldBus

/**
 * PrivacyShield — Covers the entire dashboard with a neutral screen.
 * 
 * Use when projecting / screen-sharing to prevent students from seeing
 * device controls, screenshots, passwords, or other sensitive info.
 * 
 * Toggle: Ctrl+Shift+H  (or the floating eye button)
 * 
 * The overlay sits above everything (z-index 99999) and blocks all
 * mouse/keyboard interaction with the dashboard underneath.
 * 
 * When a broadcast is active, a chat button appears so the teacher can
 * communicate with students without leaving the privacy screen.
 */
const PrivacyShield = () => {
  const [active, setActive] = useState(false);
  const [showHint, setShowHint] = useState(true);

  // Broadcast chat state
  const [broadcastActive, setBroadcastActive] = useState(broadcastChatBus.isActive());
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState('');
  const [unreadCount, setUnreadCount] = useState(0);
  const chatEndRef = useRef(null);
  const chatOpenRef = useRef(false);

  // Keep ref in sync
  useEffect(() => { chatOpenRef.current = chatOpen; }, [chatOpen]);

  const toggle = useCallback(() => {
    setActive(prev => !prev);
  }, []);

  // Listen for programmatic activate/deactivate from other components (e.g. broadcast start/stop)
  useEffect(() => {
    return privacyShield._subscribe((action) => {
      if (action === 'activate')   setActive(true);
      if (action === 'deactivate') setActive(false);
      if (action === 'toggle')     setActive(prev => !prev);
    });
  }, []);

  // Subscribe to broadcast chat bus: status + messages
  useEffect(() => {
    const unsubStatus = broadcastChatBus.onStatusChange((isActive) => {
      setBroadcastActive(isActive);
      if (!isActive) {
        setChatOpen(false);
        setChatMessages([]);
        setUnreadCount(0);
      } else {
        // Load any existing history
        setChatMessages(broadcastChatBus.getHistory());
      }
    });

    const unsubMessages = broadcastChatBus.subscribe((msg) => {
      setChatMessages(prev => [...prev.slice(-99), msg]);
      if (!chatOpenRef.current) {
        setUnreadCount(prev => prev + 1);
      }
    });

    return () => {
      unsubStatus();
      unsubMessages();
    };
  }, []);

  // Auto-scroll chat to bottom
  useEffect(() => {
    if (chatEndRef.current && chatOpen) {
      chatEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [chatMessages, chatOpen]);

  // Global keyboard shortcut: Ctrl+Shift+H
  useEffect(() => {
    const handler = (e) => {
      if (e.ctrlKey && e.shiftKey && (e.key === 'H' || e.key === 'h')) {
        e.preventDefault();
        e.stopPropagation();
        toggle();
      }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  }, [toggle]);

  // Hide the hint after 8 seconds
  useEffect(() => {
    const t = setTimeout(() => setShowHint(false), 8000);
    return () => clearTimeout(t);
  }, []);

  const handleSendChat = useCallback(() => {
    // Frontend sanitization: strip HTML tags, collapse whitespace, enforce 500-char limit
    const text = chatInput.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!text) return;
    const safeName = 'Teacher'; // Already known safe
    broadcastChatBus.send(text, safeName);
    setChatInput('');
  }, [chatInput]);

  const handleChatKeyDown = useCallback((e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendChat();
    }
    // Prevent shortcut from firing while typing
    e.stopPropagation();
  }, [handleSendChat]);

  const openChat = useCallback(() => {
    setChatOpen(true);
    setUnreadCount(0);
  }, []);

  const formatTime = (ts) => {
    const d = new Date(ts);
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  return (
    <>
      {/* Floating toggle button (always visible, bottom-right, above notification button) */}
      <Tooltip
        title={active ? 'Show Dashboard (Ctrl+Shift+H)' : 'Privacy Shield (Ctrl+Shift+H)'}
        placement="left"
      >
        <IconButton
          onClick={toggle}
          size="small"
          sx={{
            position: 'fixed',
            bottom: 80,
            right: 24,
            zIndex: 100000,
            bgcolor: active ? 'success.main' : 'action.hover',
            color: active ? '#fff' : 'text.secondary',
            opacity: active ? 1 : 0.5,
            '&:hover': {
              bgcolor: active ? 'success.dark' : 'action.selected',
              opacity: 1,
            },
            boxShadow: 2,
            width: 36,
            height: 36,
            transition: 'all 0.2s ease',
          }}
        >
          {active ? <VisibilityIcon fontSize="small" /> : <VisibilityOffIcon fontSize="small" />}
        </IconButton>
      </Tooltip>

      {/* Startup hint */}
      <Fade in={showHint && !active} timeout={500}>
        <Chip
          label="Ctrl+Shift+H to hide dashboard while sharing screen"
          size="small"
          variant="outlined"
          onDelete={() => setShowHint(false)}
          sx={{
            position: 'fixed',
            bottom: 120,
            right: 24,
            zIndex: 100000,
            fontSize: '0.7rem',
            opacity: 0.7,
          }}
        />
      </Fade>

      {/* Full-screen privacy overlay */}
      <Fade in={active} timeout={200}>
        <Box
          onClick={(e) => {
            // Only toggle if they double-click (prevents accidental reveal)
          }}
          onDoubleClick={toggle}
          sx={{
            display: active ? 'flex' : 'none',
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 99999,
            bgcolor: '#1a1a2e',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            cursor: 'default',
            userSelect: 'none',
            // Block all interaction with content underneath
            pointerEvents: 'auto',
          }}
        >
          <SchoolIcon sx={{ fontSize: 80, color: '#e2e8f0', opacity: 0.3, mb: 2 }} />
          <Typography
            variant="h3"
            sx={{
              color: '#e2e8f0',
              opacity: 0.4,
              fontWeight: 300,
              letterSpacing: 4,
              textTransform: 'uppercase',
              mb: 1,
            }}
          >
            Class in Session
          </Typography>
          {broadcastActive && (
            <Chip
              label="● Broadcasting Live"
              size="small"
              sx={{
                bgcolor: 'rgba(244,67,54,0.15)',
                color: '#ef5350',
                fontWeight: 600,
                fontSize: '0.8rem',
                mb: 2,
                animation: 'pulse 2s ease-in-out infinite',
                '@keyframes pulse': {
                  '0%, 100%': { opacity: 1 },
                  '50%': { opacity: 0.6 },
                },
              }}
            />
          )}
          <Typography
            variant="body2"
            sx={{ color: '#94a3b8', opacity: 0.3, mt: 4 }}
          >
            Press Ctrl+Shift+H or double-click to return to dashboard
          </Typography>
          <Typography
            variant="body2"
            sx={{ color: '#94a3b8', opacity: 0.25, mt: 1, fontSize: '0.75rem' }}
          >
            {broadcastActive
              ? 'Your screen is being broadcast to student devices.'
              : 'Agents see this screen during broadcast. Your dashboard is still accessible.'}
          </Typography>

          {/* ── Chat button and panel moved outside overlay ── */}
        </Box>
      </Fade>

      {/* ── Floating Broadcast Status Pill (always visible during broadcast, even without privacy shield) ── */}
      {broadcastActive && !active && (
        <Fade in timeout={300}>
          <Chip
            icon={<ShieldIcon sx={{ fontSize: 16 }} />}
            label="Privacy Shield Off — Student screens visible"
            onClick={() => setActive(true)}
            size="small"
            sx={{
              position: 'fixed',
              top: 12,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 100000,
              bgcolor: 'rgba(244,67,54,0.9)',
              color: '#fff',
              fontWeight: 600,
              fontSize: '0.72rem',
              cursor: 'pointer',
              boxShadow: '0 2px 12px rgba(244,67,54,0.4)',
              '&:hover': { bgcolor: 'rgba(211,47,47,0.95)' },
              animation: 'pulse 2s ease-in-out infinite',
              '@keyframes pulse': {
                '0%, 100%': { opacity: 1 },
                '50%': { opacity: 0.75 },
              },
            }}
          />
        </Fade>
      )}

      {/* ── Broadcast Chat Button (bottom-left, ALWAYS visible during broadcast) ── */}
      {broadcastActive && !chatOpen && (
        <Tooltip title="Chat with students" placement="right">
          <IconButton
            onClick={(e) => { e.stopPropagation(); openChat(); }}
            sx={{
              position: 'fixed',
              bottom: 24,
              left: 24,
              zIndex: 100001,
              bgcolor: '#3b82f6',
              color: '#fff',
              width: 52,
              height: 52,
              '&:hover': { bgcolor: '#2563eb' },
              boxShadow: '0 4px 20px rgba(59,130,246,0.4)',
              transition: 'all 0.2s ease',
            }}
          >
            <Badge badgeContent={unreadCount} color="error" max={99}>
              <ChatIcon />
            </Badge>
          </IconButton>
        </Tooltip>
      )}

      {/* ── Broadcast Chat Panel (ALWAYS available during broadcast) ── */}
      <Slide direction="up" in={broadcastActive && chatOpen} mountOnEnter unmountOnExit>
        <Paper
          elevation={8}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          sx={{
            position: 'fixed',
            bottom: 16,
            left: 16,
            width: 370,
            maxWidth: 'calc(100vw - 32px)',
            height: 460,
            maxHeight: 'calc(100vh - 32px)',
            zIndex: 100001,
            display: 'flex',
            flexDirection: 'column',
            bgcolor: '#16213e',
            borderRadius: 3,
            overflow: 'hidden',
            border: '1px solid rgba(255,255,255,0.08)',
          }}
        >
          {/* Chat header */}
          <Box sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            px: 2,
            py: 1.5,
            bgcolor: '#0f3460',
            borderBottom: '1px solid rgba(255,255,255,0.06)',
          }}>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
              <ChatIcon sx={{ color: '#60a5fa', fontSize: 20 }} />
              <Typography variant="subtitle2" sx={{ color: '#e2e8f0', fontWeight: 600 }}>
                Broadcast Chat
              </Typography>
              <Chip
                label="Live"
                size="small"
                sx={{
                  bgcolor: 'rgba(244,67,54,0.2)',
                  color: '#ef5350',
                  fontSize: '0.65rem',
                  height: 20,
                }}
              />
            </Box>
            <IconButton
              size="small"
              onClick={() => setChatOpen(false)}
              sx={{ color: '#94a3b8', '&:hover': { color: '#e2e8f0' } }}
            >
              <CloseIcon fontSize="small" />
            </IconButton>
          </Box>

          {/* Chat messages */}
          <Box sx={{
            flex: 1,
            overflow: 'auto',
            px: 2,
            py: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: 0.5,
            '&::-webkit-scrollbar': { width: 6 },
            '&::-webkit-scrollbar-track': { bgcolor: 'transparent' },
            '&::-webkit-scrollbar-thumb': { bgcolor: 'rgba(255,255,255,0.1)', borderRadius: 3 },
          }}>
            {chatMessages.length === 0 && (
              <Box sx={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Typography variant="body2" sx={{ color: '#64748b', fontStyle: 'italic' }}>
                  No messages yet. Chat with your students!
                </Typography>
              </Box>
            )}
            {chatMessages.map((msg) => {
              const isTeacher = msg.sender === 'teacher';
              return (
                <Box
                  key={msg.id}
                  sx={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: isTeacher ? 'flex-end' : 'flex-start',
                    mb: 0.5,
                  }}
                >
                  <Typography
                    variant="caption"
                    sx={{
                      color: isTeacher ? '#60a5fa' : '#a78bfa',
                      fontSize: '0.65rem',
                      fontWeight: 600,
                      mb: 0.2,
                      px: 1,
                    }}
                  >
                    {msg.senderName || (isTeacher ? 'You' : 'Student')}
                    <span style={{ marginLeft: 6, opacity: 0.5, fontWeight: 400 }}>
                      {formatTime(msg.timestamp)}
                    </span>
                  </Typography>
                  <Box
                    sx={{
                      maxWidth: '80%',
                      px: 1.5,
                      py: 0.75,
                      borderRadius: isTeacher ? '12px 12px 4px 12px' : '12px 12px 12px 4px',
                      bgcolor: isTeacher ? 'rgba(59,130,246,0.15)' : 'rgba(167,139,250,0.1)',
                      border: `1px solid ${isTeacher ? 'rgba(59,130,246,0.2)' : 'rgba(167,139,250,0.15)'}`,
                    }}
                  >
                    <Typography
                      variant="body2"
                      sx={{
                        color: '#e2e8f0',
                        fontSize: '0.85rem',
                        lineHeight: 1.4,
                        wordBreak: 'break-word',
                      }}
                    >
                      {msg.text}
                    </Typography>
                  </Box>
                </Box>
              );
            })}
            <div ref={chatEndRef} />
          </Box>

          {/* Chat input */}
          <Box sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            px: 1.5,
            py: 1,
            borderTop: '1px solid rgba(255,255,255,0.06)',
            bgcolor: '#0d1b2a',
          }}>
            <TextField
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value.slice(0, 500))}
              onKeyDown={handleChatKeyDown}
              placeholder="Type a message…"
              size="small"
              fullWidth
              autoComplete="off"
              inputProps={{ maxLength: 500 }}
              slotProps={{
                input: {
                  sx: {
                    color: '#e2e8f0',
                    fontSize: '0.85rem',
                    bgcolor: 'rgba(255,255,255,0.04)',
                    borderRadius: 2,
                    '& fieldset': { borderColor: 'rgba(255,255,255,0.08)' },
                    '&:hover fieldset': { borderColor: 'rgba(255,255,255,0.15)' },
                    '&.Mui-focused fieldset': { borderColor: '#3b82f6' },
                  },
                },
              }}
            />
            <IconButton
              onClick={handleSendChat}
              disabled={!chatInput.trim()}
              size="small"
              sx={{
                color: chatInput.trim() ? '#3b82f6' : '#475569',
                '&:hover': { color: '#60a5fa' },
              }}
            >
              <SendIcon fontSize="small" />
            </IconButton>
          </Box>
        </Paper>
      </Slide>
    </>
  );
};

export default PrivacyShield;

// Re-export the programmatic bus for backwards compatibility.
// eslint-disable-next-line react-refresh/only-export-components
export { privacyShield } from '../utils/privacyShieldBus';
