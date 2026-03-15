import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Box,
  Paper,
  Typography,
  IconButton,
  Button,
  Tooltip,
  CircularProgress,
  Alert,
  Select,
  MenuItem,
  FormControl,
  InputLabel,
  Chip,
  Divider,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  useTheme
} from '@mui/material';
import {
  Close as CloseIcon,
  Fullscreen as FullscreenIcon,
  FullscreenExit as FullscreenExitIcon,
  ContentCopy as CopyIcon,
  ContentPaste as PasteIcon,
  Refresh as RefreshIcon,
  Settings as SettingsIcon,
  Download as DownloadIcon,
  FiberManualRecord as RecordIcon
} from '@mui/icons-material';
import { Terminal } from 'xterm';
import { FitAddon } from 'xterm-addon-fit';
import { WebLinksAddon } from 'xterm-addon-web-links';
import { SearchAddon } from 'xterm-addon-search';
import 'xterm/css/xterm.css';
import tokenStore from '../../services/tokenStore';

// Terminal themes
const TERMINAL_THEMES = {
  default: {
    background: '#1e1e1e',
    foreground: '#d4d4d4',
    cursor: '#ffffff',
    cursorAccent: '#1e1e1e',
    selection: 'rgba(255, 255, 255, 0.3)',
    black: '#000000',
    red: '#cd3131',
    green: '#0dbc79',
    yellow: '#e5e510',
    blue: '#2472c8',
    magenta: '#bc3fbc',
    cyan: '#11a8cd',
    white: '#e5e5e5',
    brightBlack: '#666666',
    brightRed: '#f14c4c',
    brightGreen: '#23d18b',
    brightYellow: '#f5f543',
    brightBlue: '#3b8eea',
    brightMagenta: '#d670d6',
    brightCyan: '#29b8db',
    brightWhite: '#ffffff'
  },
  light: {
    background: '#ffffff',
    foreground: '#333333',
    cursor: '#333333',
    cursorAccent: '#ffffff',
    selection: 'rgba(0, 0, 0, 0.2)',
    black: '#000000',
    red: '#c91b00',
    green: '#00c200',
    yellow: '#c7c400',
    blue: '#0225c7',
    magenta: '#c930c7',
    cyan: '#00c5c7',
    white: '#c7c7c7',
    brightBlack: '#686868',
    brightRed: '#ff6d67',
    brightGreen: '#5ff967',
    brightYellow: '#fefb67',
    brightBlue: '#6871ff',
    brightMagenta: '#ff76ff',
    brightCyan: '#5ffdff',
    brightWhite: '#ffffff'
  },
  monokai: {
    background: '#272822',
    foreground: '#f8f8f2',
    cursor: '#f8f8f2',
    cursorAccent: '#272822',
    selection: 'rgba(255, 255, 255, 0.2)',
    black: '#272822',
    red: '#f92672',
    green: '#a6e22e',
    yellow: '#f4bf75',
    blue: '#66d9ef',
    magenta: '#ae81ff',
    cyan: '#a1efe4',
    white: '#f8f8f2',
    brightBlack: '#75715e',
    brightRed: '#f92672',
    brightGreen: '#a6e22e',
    brightYellow: '#f4bf75',
    brightBlue: '#66d9ef',
    brightMagenta: '#ae81ff',
    brightCyan: '#a1efe4',
    brightWhite: '#f9f8f5'
  }
};

/**
 * Web Terminal Component
 * Secure remote shell access to devices via WebSocket
 */
const WebTerminal = ({
  deviceId,
  deviceName,
  sessionId: initialSessionId,
  wsUrl,
  organizationId,
  onClose,
  maxHeight = 500,
  showToolbar = true
}) => {
  const theme = useTheme();
  const terminalRef = useRef(null);
  const containerRef = useRef(null);
  const wsRef = useRef(null);
  const terminalInstanceRef = useRef(null);
  const fitAddonRef = useRef(null);
  const searchAddonRef = useRef(null);

  // State
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(true);
  const [error, setError] = useState(null);
  const [sessionId, setSessionId] = useState(initialSessionId);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingBuffer, setRecordingBuffer] = useState([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  
  // Settings state
  const [settings, setSettings] = useState({
    theme: 'default',
    fontSize: 14,
    fontFamily: 'Menlo, Monaco, "Courier New", monospace',
    cursorBlink: true,
    cursorStyle: 'block', // 'block', 'underline', 'bar'
    scrollback: 1000,
    bellStyle: 'none'
  });

  // Initialize terminal
  useEffect(() => {
    if (!terminalRef.current || terminalInstanceRef.current) return;

    const terminal = new Terminal({
      theme: TERMINAL_THEMES[settings.theme],
      fontSize: settings.fontSize,
      fontFamily: settings.fontFamily,
      cursorBlink: settings.cursorBlink,
      cursorStyle: settings.cursorStyle,
      scrollback: settings.scrollback,
      bellStyle: settings.bellStyle,
      allowTransparency: true,
      convertEol: true,
      disableStdin: false,
      rows: 24,
      cols: 80
    });

    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon();
    const searchAddon = new SearchAddon();

    terminal.loadAddon(fitAddon);
    terminal.loadAddon(webLinksAddon);
    terminal.loadAddon(searchAddon);

    terminal.open(terminalRef.current);
    
    // Initial fit
    setTimeout(() => {
      fitAddon.fit();
    }, 100);

    terminalInstanceRef.current = terminal;
    fitAddonRef.current = fitAddon;
    searchAddonRef.current = searchAddon;

    // Handle terminal input
    terminal.onData((data) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({
          type: 'input',
          data
        }));

        // Record if recording is active
        if (isRecording) {
          setRecordingBuffer(prev => [...prev, { type: 'input', data, timestamp: Date.now() }]);
        }
      }
    });

    // Handle resize
    terminal.onResize(({ cols, rows }) => {
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({
          type: 'resize',
          cols,
          rows
        }));
      }
    });

    return () => {
      terminal.dispose();
      terminalInstanceRef.current = null;
    };
  }, []);

  // Apply settings changes
  useEffect(() => {
    const terminal = terminalInstanceRef.current;
    if (!terminal) return;

    terminal.options.theme = TERMINAL_THEMES[settings.theme];
    terminal.options.fontSize = settings.fontSize;
    terminal.options.fontFamily = settings.fontFamily;
    terminal.options.cursorBlink = settings.cursorBlink;
    terminal.options.cursorStyle = settings.cursorStyle;

    // Refit after font changes
    if (fitAddonRef.current) {
      fitAddonRef.current.fit();
    }
  }, [settings]);

  // Connect to WebSocket
  useEffect(() => {
    if (!deviceId || !wsUrl) return;

    const token = tokenStore.getToken();
    const wsUrlWithParams = `${wsUrl}?token=${token}&deviceId=${deviceId}${sessionId ? `&sessionId=${sessionId}` : ''}`;

    const ws = new WebSocket(wsUrlWithParams);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnecting(false);
      setConnected(true);
      setError(null);
      
      terminalInstanceRef.current?.write('\r\n\x1b[32mConnected to device\x1b[0m\r\n\r\n');
      
      // Send initial resize
      if (fitAddonRef.current && terminalInstanceRef.current) {
        const dims = fitAddonRef.current.proposeDimensions();
        if (dims) {
          ws.send(JSON.stringify({
            type: 'resize',
            cols: dims.cols,
            rows: dims.rows
          }));
        }
      }
    };

    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);

        switch (message.type) {
          case 'output':
            terminalInstanceRef.current?.write(message.data);
            
            // Record if recording
            if (isRecording) {
              setRecordingBuffer(prev => [...prev, { type: 'output', data: message.data, timestamp: Date.now() }]);
            }
            break;

          case 'session':
            setSessionId(message.sessionId);
            break;

          case 'error':
            terminalInstanceRef.current?.write(`\r\n\x1b[31mError: ${message.message}\x1b[0m\r\n`);
            break;

          case 'close':
            terminalInstanceRef.current?.write(`\r\n\x1b[33mSession closed: ${message.reason || 'Unknown'}\x1b[0m\r\n`);
            setConnected(false);
            break;

          default:
            console.log('Unknown terminal message:', message);
        }
      } catch (e) {
        // Handle plain text output
        terminalInstanceRef.current?.write(event.data);
      }
    };

    ws.onerror = (event) => {
      console.error('Terminal WebSocket error:', event);
      setError('Connection error');
      terminalInstanceRef.current?.write('\r\n\x1b[31mConnection error\x1b[0m\r\n');
    };

    ws.onclose = (event) => {
      setConnected(false);
      setConnecting(false);
      
      if (event.code !== 1000) {
        setError(`Disconnected (code: ${event.code})`);
        terminalInstanceRef.current?.write(`\r\n\x1b[31mDisconnected (code: ${event.code})\x1b[0m\r\n`);
      }
    };

    return () => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1000, 'Component unmounted');
      }
    };
  }, [deviceId, wsUrl, sessionId]);

  // Handle window resize
  useEffect(() => {
    const handleResize = () => {
      if (fitAddonRef.current) {
        fitAddonRef.current.fit();
      }
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Reconnect
  const handleReconnect = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close();
    }
    setConnecting(true);
    setError(null);
    setSessionId(null);
    
    // Clear terminal
    terminalInstanceRef.current?.clear();
    terminalInstanceRef.current?.write('\x1b[33mReconnecting...\x1b[0m\r\n');
  }, []);

  // Copy selection
  const handleCopy = useCallback(() => {
    const selection = terminalInstanceRef.current?.getSelection();
    if (selection) {
      navigator.clipboard.writeText(selection);
    }
  }, []);

  // Paste from clipboard
  const handlePaste = useCallback(async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({
          type: 'input',
          data: text
        }));
      }
    } catch (err) {
      console.error('Failed to paste:', err);
    }
  }, []);

  // Toggle fullscreen
  const handleFullscreen = useCallback(() => {
    if (!containerRef.current) return;

    if (!isFullscreen) {
      containerRef.current.requestFullscreen?.();
    } else {
      document.exitFullscreen?.();
    }
    setIsFullscreen(!isFullscreen);
    
    // Refit after fullscreen change
    setTimeout(() => {
      fitAddonRef.current?.fit();
    }, 100);
  }, [isFullscreen]);

  // Toggle recording
  const handleToggleRecording = useCallback(() => {
    if (isRecording) {
      // Stop recording and download
      downloadRecording();
    }
    setIsRecording(!isRecording);
    if (!isRecording) {
      setRecordingBuffer([]);
    }
  }, [isRecording, recordingBuffer]);

  // Download recording
  const downloadRecording = useCallback(() => {
    if (recordingBuffer.length === 0) return;

    const content = JSON.stringify({
      deviceId,
      deviceName,
      sessionId,
      startTime: recordingBuffer[0]?.timestamp,
      endTime: recordingBuffer[recordingBuffer.length - 1]?.timestamp,
      events: recordingBuffer
    }, null, 2);

    const blob = new Blob([content], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `terminal-session-${deviceId}-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [recordingBuffer, deviceId, deviceName, sessionId]);

  return (
    <Paper
      ref={containerRef}
      sx={{
        display: 'flex',
        flexDirection: 'column',
        height: isFullscreen ? '100vh' : 'auto',
        maxHeight: isFullscreen ? '100vh' : maxHeight,
        overflow: 'hidden'
      }}
    >
      {/* Toolbar */}
      {showToolbar && (
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            p: 1,
            borderBottom: 1,
            borderColor: 'divider',
            backgroundColor: theme.palette.grey[100]
          }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
            {deviceName || deviceId}
          </Typography>

          <Chip
            size="small"
            label={connected ? 'Connected' : connecting ? 'Connecting...' : 'Disconnected'}
            color={connected ? 'success' : connecting ? 'warning' : 'error'}
            sx={{ height: 20 }}
          />

          {sessionId && (
            <Typography variant="caption" color="textSecondary">
              Session: {sessionId.slice(0, 8)}
            </Typography>
          )}

          <Box sx={{ flexGrow: 1 }} />

          {isRecording && (
            <Chip
              size="small"
              icon={<RecordIcon sx={{ color: 'red' }} />}
              label="Recording"
              sx={{ backgroundColor: 'rgba(255,0,0,0.1)' }}
            />
          )}

          <Tooltip title="Copy Selection">
            <IconButton size="small" onClick={handleCopy}>
              <CopyIcon fontSize="small" />
            </IconButton>
          </Tooltip>

          <Tooltip title="Paste">
            <IconButton size="small" onClick={handlePaste}>
              <PasteIcon fontSize="small" />
            </IconButton>
          </Tooltip>

          <Divider orientation="vertical" flexItem sx={{ mx: 0.5 }} />

          <Tooltip title={isRecording ? 'Stop Recording & Download' : 'Start Recording'}>
            <IconButton
              size="small"
              onClick={handleToggleRecording}
              color={isRecording ? 'error' : 'default'}
            >
              {isRecording ? <DownloadIcon fontSize="small" /> : <RecordIcon fontSize="small" />}
            </IconButton>
          </Tooltip>

          <Tooltip title="Reconnect">
            <IconButton size="small" onClick={handleReconnect} disabled={connecting}>
              <RefreshIcon fontSize="small" />
            </IconButton>
          </Tooltip>

          <Tooltip title="Settings">
            <IconButton size="small" onClick={() => setSettingsOpen(true)}>
              <SettingsIcon fontSize="small" />
            </IconButton>
          </Tooltip>

          <Tooltip title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}>
            <IconButton size="small" onClick={handleFullscreen}>
              {isFullscreen ? <FullscreenExitIcon fontSize="small" /> : <FullscreenIcon fontSize="small" />}
            </IconButton>
          </Tooltip>

          {onClose && (
            <Tooltip title="Close Terminal">
              <IconButton size="small" onClick={onClose} color="error">
                <CloseIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          )}
        </Box>
      )}

      {/* Error display */}
      {error && !connecting && (
        <Alert severity="error" sx={{ borderRadius: 0 }}>
          {error}
          <Button size="small" onClick={handleReconnect} sx={{ ml: 2 }}>
            Retry
          </Button>
        </Alert>
      )}

      {/* Terminal container */}
      <Box
        sx={{
          flexGrow: 1,
          backgroundColor: TERMINAL_THEMES[settings.theme]?.background || '#1e1e1e',
          p: 1,
          position: 'relative',
          minHeight: 300
        }}
      >
        {connecting && (
          <Box
            sx={{
              position: 'absolute',
              top: '50%',
              left: '50%',
              transform: 'translate(-50%, -50%)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 2,
              zIndex: 1
            }}
          >
            <CircularProgress size={40} />
            <Typography variant="body2" sx={{ color: '#fff' }}>
              Connecting to {deviceName || deviceId}...
            </Typography>
          </Box>
        )}

        <Box
          ref={terminalRef}
          sx={{
            height: '100%',
            opacity: connecting ? 0.3 : 1,
            '& .xterm': {
              height: '100%'
            },
            '& .xterm-viewport': {
              overflow: 'auto !important'
            }
          }}
        />
      </Box>

      {/* Settings Dialog */}
      <Dialog open={settingsOpen} onClose={() => setSettingsOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Terminal Settings</DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, mt: 1 }}>
            <FormControl fullWidth>
              <InputLabel>Theme</InputLabel>
              <Select
                value={settings.theme}
                label="Theme"
                onChange={(e) => setSettings({ ...settings, theme: e.target.value })}
              >
                <MenuItem value="default">Default (Dark)</MenuItem>
                <MenuItem value="light">Light</MenuItem>
                <MenuItem value="monokai">Monokai</MenuItem>
              </Select>
            </FormControl>

            <Box>
              <Typography variant="body2" gutterBottom>
                Font Size: {settings.fontSize}px
              </Typography>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <Typography variant="caption">10</Typography>
                <Box sx={{ flexGrow: 1 }}>
                  <input
                    type="range"
                    min="10"
                    max="24"
                    value={settings.fontSize}
                    onChange={(e) => setSettings({ ...settings, fontSize: parseInt(e.target.value) })}
                    style={{ width: '100%' }}
                  />
                </Box>
                <Typography variant="caption">24</Typography>
              </Box>
            </Box>

            <FormControl fullWidth>
              <InputLabel>Cursor Style</InputLabel>
              <Select
                value={settings.cursorStyle}
                label="Cursor Style"
                onChange={(e) => setSettings({ ...settings, cursorStyle: e.target.value })}
              >
                <MenuItem value="block">Block</MenuItem>
                <MenuItem value="underline">Underline</MenuItem>
                <MenuItem value="bar">Bar</MenuItem>
              </Select>
            </FormControl>

            <TextField
              label="Font Family"
              value={settings.fontFamily}
              onChange={(e) => setSettings({ ...settings, fontFamily: e.target.value })}
              fullWidth
              size="small"
            />

            <Box>
              <Typography variant="body2" gutterBottom>
                Scrollback Lines: {settings.scrollback}
              </Typography>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <Typography variant="caption">100</Typography>
                <Box sx={{ flexGrow: 1 }}>
                  <input
                    type="range"
                    min="100"
                    max="10000"
                    step="100"
                    value={settings.scrollback}
                    onChange={(e) => setSettings({ ...settings, scrollback: parseInt(e.target.value) })}
                    style={{ width: '100%' }}
                  />
                </Box>
                <Typography variant="caption">10000</Typography>
              </Box>
            </Box>
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setSettingsOpen(false)}>Close</Button>
        </DialogActions>
      </Dialog>
    </Paper>
  );
};

export default WebTerminal;
