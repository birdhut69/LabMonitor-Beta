import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  Box,
  Paper,
  Typography,
  IconButton,
  Button,
  Tooltip,
  Slider,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Chip,
  Divider,
  SpeedDial,
  SpeedDialIcon,
  SpeedDialAction,
  Menu,
  ToggleButton,
  ToggleButtonGroup,
  Alert,
  Snackbar,
  CircularProgress,
  useTheme
} from '@mui/material';
import {
  ZoomIn as ZoomInIcon,
  ZoomOut as ZoomOutIcon,
  FitScreen as FitScreenIcon,
  Save as SaveIcon,
  Undo as UndoIcon,
  Redo as RedoIcon,
  Grid3x3 as GridIcon,
  AutoFixHigh as AutoArrangeIcon,
  Add as AddIcon,
  Rectangle as RectangleIcon,
  Circle as CircleIcon,
  TextFields as TextIcon,
  Computer as ComputerIcon,
  Edit as EditIcon,
  Delete as DeleteIcon,
  Lock as LockIcon,
  LockOpen as LockOpenIcon,
  Layers as LayersIcon,
  Visibility as VisibilityIcon,
  VisibilityOff as VisibilityOffIcon
} from '@mui/icons-material';
import axios from 'axios';

// Device status colors
const STATUS_COLORS = {
  online: '#4caf50',
  offline: '#9e9e9e',
  busy: '#ff9800',
  error: '#f44336',
  examMode: '#9c27b0'
};

// Default element styles
const DEFAULT_STYLES = {
  device: {
    width: 60,
    height: 60,
    backgroundColor: '#e3f2fd',
    borderColor: '#1976d2',
    borderWidth: 2,
    borderRadius: 8
  },
  rectangle: {
    width: 100,
    height: 80,
    backgroundColor: '#f5f5f5',
    borderColor: '#bdbdbd',
    borderWidth: 1,
    borderRadius: 4
  },
  circle: {
    width: 80,
    height: 80,
    backgroundColor: '#e8f5e9',
    borderColor: '#81c784',
    borderWidth: 1,
    borderRadius: 40
  },
  text: {
    fontSize: 14,
    color: '#212121',
    fontWeight: 'normal'
  }
};

/**
 * Floor Plan Designer Component
 */
const FloorPlanDesigner = ({ labId, organizationId, readOnly = false }) => {
  const theme = useTheme();
  const canvasRef = useRef(null);
  const containerRef = useRef(null);

  // State
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [floorPlan, setFloorPlan] = useState(null);
  const [devices, setDevices] = useState([]);
  const [devicePlacements, setDevicePlacements] = useState([]);
  const [staticElements, setStaticElements] = useState([]);
  const [zones, setZones] = useState([]);
  
  // Canvas state
  const [zoom, setZoom] = useState(1);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [showGrid, setShowGrid] = useState(true);
  const [gridSize, setGridSize] = useState(20);
  const [snapToGrid, setSnapToGrid] = useState(true);
  
  // Selection state
  const [selectedElement, setSelectedElement] = useState(null);
  const [selectedType, setSelectedType] = useState(null); // 'device', 'static', 'zone'
  const [isDragging, setIsDragging] = useState(false);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  
  // Tool state
  const [activeTool, setActiveTool] = useState('select'); // 'select', 'pan', 'addDevice', 'addRect', etc.
  const [isLocked, setIsLocked] = useState(false);
  
  // History for undo/redo
  const [history, setHistory] = useState([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  
  // UI state
  const [contextMenu, setContextMenu] = useState(null);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const [addDeviceOpen, setAddDeviceOpen] = useState(false);
  const [snackbar, setSnackbar] = useState({ open: false, message: '', severity: 'success' });
  const [layerVisibility, setLayerVisibility] = useState({
    devices: true,
    zones: true,
    staticElements: true,
    labels: true
  });

  // Fetch floor plan data
  const fetchFloorPlan = useCallback(async () => {
    if (!labId) return;

    try {
      setLoading(true);
      const headers = organizationId ? { 'X-Organization-ID': organizationId } : {};

      const [floorPlanRes, devicesRes] = await Promise.all([
        axios.get(`/api/floorplans/lab/${labId}`, { headers }).catch(() => null),
        axios.get(`/api/devices?lab=${labId}`, { headers })
      ]);

      if (floorPlanRes?.data?.success && floorPlanRes.data.data) {
        const fp = floorPlanRes.data.data;
        setFloorPlan(fp);
        setDevicePlacements(fp.devicePlacements || []);
        setStaticElements(fp.staticElements || []);
        setZones(fp.zones || []);
        
        if (fp.settings) {
          setGridSize(fp.settings.gridSize || 20);
          setSnapToGrid(fp.settings.snapToGrid !== false);
          setShowGrid(fp.settings.showGrid !== false);
          setZoom(fp.settings.defaultZoom || 1);
        }
      }

      if (devicesRes?.data) {
        const deviceList = Array.isArray(devicesRes.data) 
          ? devicesRes.data 
          : devicesRes.data.data || [];
        setDevices(deviceList);
      }
    } catch (err) {
      console.error('Failed to fetch floor plan:', err);
      showSnackbar('Failed to load floor plan', 'error');
    } finally {
      setLoading(false);
    }
  }, [labId, organizationId]);

  useEffect(() => {
    fetchFloorPlan();
  }, [fetchFloorPlan]);

  // Save floor plan
  const saveFloorPlan = async () => {
    if (readOnly) return;

    try {
      setSaving(true);
      const headers = organizationId ? { 'X-Organization-ID': organizationId } : {};

      const data = {
        labId,
        dimensions: floorPlan?.dimensions || { width: 800, height: 600 },
        devicePlacements,
        staticElements,
        zones,
        settings: {
          gridSize,
          snapToGrid,
          showGrid,
          defaultZoom: zoom
        }
      };

      if (floorPlan?._id) {
        await axios.put(`/api/floorplans/${floorPlan._id}`, data, { headers });
      } else {
        const response = await axios.post('/api/floorplans', data, { headers });
        if (response.data?.success) {
          setFloorPlan(response.data.data);
        }
      }

      showSnackbar('Floor plan saved successfully', 'success');
    } catch (err) {
      console.error('Failed to save floor plan:', err);
      showSnackbar('Failed to save floor plan', 'error');
    } finally {
      setSaving(false);
    }
  };

  // Auto-arrange devices
  const autoArrange = async () => {
    if (readOnly) return;

    try {
      const headers = organizationId ? { 'X-Organization-ID': organizationId } : {};
      const response = await axios.post(
        `/api/floorplans/${floorPlan?._id}/auto-arrange`,
        { layout: 'grid', spacing: 80 },
        { headers }
      );

      if (response.data?.success) {
        setDevicePlacements(response.data.data.devicePlacements);
        showSnackbar('Devices auto-arranged', 'success');
        pushToHistory();
      }
    } catch (err) {
      console.error('Failed to auto-arrange:', err);
      showSnackbar('Failed to auto-arrange devices', 'error');
    }
  };

  // History management
  const pushToHistory = () => {
    const state = { devicePlacements, staticElements, zones };
    const newHistory = history.slice(0, historyIndex + 1);
    newHistory.push(JSON.parse(JSON.stringify(state)));
    setHistory(newHistory);
    setHistoryIndex(newHistory.length - 1);
  };

  const undo = () => {
    if (historyIndex > 0) {
      const prevState = history[historyIndex - 1];
      setDevicePlacements(prevState.devicePlacements);
      setStaticElements(prevState.staticElements);
      setZones(prevState.zones);
      setHistoryIndex(historyIndex - 1);
    }
  };

  const redo = () => {
    if (historyIndex < history.length - 1) {
      const nextState = history[historyIndex + 1];
      setDevicePlacements(nextState.devicePlacements);
      setStaticElements(nextState.staticElements);
      setZones(nextState.zones);
      setHistoryIndex(historyIndex + 1);
    }
  };

  // Element manipulation
  const snapPosition = (x, y) => {
    if (!snapToGrid) return { x, y };
    return {
      x: Math.round(x / gridSize) * gridSize,
      y: Math.round(y / gridSize) * gridSize
    };
  };

  const handleCanvasMouseDown = (e) => {
    if (isLocked || readOnly) return;

    const rect = canvasRef.current.getBoundingClientRect();
    const x = (e.clientX - rect.left - panOffset.x) / zoom;
    const y = (e.clientY - rect.top - panOffset.y) / zoom;

    if (activeTool === 'pan') {
      setIsDragging(true);
      setDragOffset({ x: e.clientX - panOffset.x, y: e.clientY - panOffset.y });
      return;
    }

    // Check if clicking on an element
    const clickedDevice = findDeviceAt(x, y);
    const clickedStatic = findStaticAt(x, y);
    const clickedZone = findZoneAt(x, y);

    if (clickedDevice) {
      setSelectedElement(clickedDevice);
      setSelectedType('device');
      setIsDragging(true);
      setDragOffset({ 
        x: x - (clickedDevice.position?.x || 0), 
        y: y - (clickedDevice.position?.y || 0) 
      });
    } else if (clickedStatic) {
      setSelectedElement(clickedStatic);
      setSelectedType('static');
      setIsDragging(true);
      setDragOffset({ 
        x: x - (clickedStatic.position?.x || 0), 
        y: y - (clickedStatic.position?.y || 0) 
      });
    } else if (clickedZone) {
      setSelectedElement(clickedZone);
      setSelectedType('zone');
    } else {
      setSelectedElement(null);
      setSelectedType(null);
    }
  };

  const handleCanvasMouseMove = (e) => {
    if (!isDragging) return;

    const rect = canvasRef.current.getBoundingClientRect();

    if (activeTool === 'pan') {
      setPanOffset({
        x: e.clientX - dragOffset.x,
        y: e.clientY - dragOffset.y
      });
      return;
    }

    if (selectedElement && selectedType) {
      const x = (e.clientX - rect.left - panOffset.x) / zoom - dragOffset.x;
      const y = (e.clientY - rect.top - panOffset.y) / zoom - dragOffset.y;
      const snapped = snapPosition(x, y);

      if (selectedType === 'device') {
        setDevicePlacements(prev => prev.map(dp =>
          dp.deviceId === selectedElement.deviceId
            ? { ...dp, position: snapped }
            : dp
        ));
      } else if (selectedType === 'static') {
        setStaticElements(prev => prev.map(se =>
          se.id === selectedElement.id
            ? { ...se, position: snapped }
            : se
        ));
      }
    }
  };

  const handleCanvasMouseUp = () => {
    if (isDragging && selectedElement) {
      pushToHistory();
    }
    setIsDragging(false);
  };

  const handleContextMenu = (e) => {
    e.preventDefault();
    if (readOnly) return;

    setContextMenu({
      x: e.clientX,
      y: e.clientY
    });
  };

  // Find elements at position
  const findDeviceAt = (x, y) => {
    for (const dp of devicePlacements) {
      const pos = dp.position || { x: 0, y: 0 };
      const style = dp.style || DEFAULT_STYLES.device;
      if (
        x >= pos.x && x <= pos.x + style.width &&
        y >= pos.y && y <= pos.y + style.height
      ) {
        return dp;
      }
    }
    return null;
  };

  const findStaticAt = (x, y) => {
    for (const se of staticElements) {
      const pos = se.position || { x: 0, y: 0 };
      const style = se.style || DEFAULT_STYLES.rectangle;
      if (
        x >= pos.x && x <= pos.x + (style.width || 100) &&
        y >= pos.y && y <= pos.y + (style.height || 80)
      ) {
        return se;
      }
    }
    return null;
  };

  const findZoneAt = (x, y) => {
    for (const zone of zones) {
      const bounds = zone.bounds || { x: 0, y: 0, width: 100, height: 100 };
      if (
        x >= bounds.x && x <= bounds.x + bounds.width &&
        y >= bounds.y && y <= bounds.y + bounds.height
      ) {
        return zone;
      }
    }
    return null;
  };

  // Delete selected element
  const deleteSelected = () => {
    if (!selectedElement || readOnly) return;

    if (selectedType === 'device') {
      setDevicePlacements(prev => prev.filter(dp => dp.deviceId !== selectedElement.deviceId));
    } else if (selectedType === 'static') {
      setStaticElements(prev => prev.filter(se => se.id !== selectedElement.id));
    } else if (selectedType === 'zone') {
      setZones(prev => prev.filter(z => z.id !== selectedElement.id));
    }

    setSelectedElement(null);
    setSelectedType(null);
    pushToHistory();
    showSnackbar('Element deleted', 'info');
  };

  // Add new static element
  const addStaticElement = (type) => {
    const newElement = {
      id: `static-${Date.now()}`,
      type,
      position: { x: 100, y: 100 },
      style: type === 'rectangle' ? DEFAULT_STYLES.rectangle : 
             type === 'circle' ? DEFAULT_STYLES.circle : DEFAULT_STYLES.text,
      label: type === 'text' ? 'Label' : ''
    };

    setStaticElements(prev => [...prev, newElement]);
    setSelectedElement(newElement);
    setSelectedType('static');
    pushToHistory();
  };

  // Add device to floor plan
  const addDeviceToFloorPlan = (device) => {
    const exists = devicePlacements.find(dp => dp.deviceId === device.deviceId);
    if (exists) {
      showSnackbar('Device already on floor plan', 'warning');
      return;
    }

    const newPlacement = {
      deviceId: device.deviceId,
      position: { x: 100, y: 100 },
      style: DEFAULT_STYLES.device,
      rotation: 0,
      label: device.name || device.deviceId
    };

    setDevicePlacements(prev => [...prev, newPlacement]);
    pushToHistory();
    setAddDeviceOpen(false);
    showSnackbar('Device added to floor plan', 'success');
  };

  // Zoom controls
  const handleZoomIn = () => setZoom(z => Math.min(z + 0.1, 3));
  const handleZoomOut = () => setZoom(z => Math.max(z - 0.1, 0.3));
  const handleFitScreen = () => {
    setZoom(1);
    setPanOffset({ x: 0, y: 0 });
  };

  // Helper functions
  const showSnackbar = (message, severity = 'success') => {
    setSnackbar({ open: true, message, severity });
  };

  const getDeviceStatus = (deviceId) => {
    const device = devices.find(d => d.deviceId === deviceId);
    return device?.status || 'offline';
  };

  // Canvas dimensions
  const canvasWidth = floorPlan?.dimensions?.width || 800;
  const canvasHeight = floorPlan?.dimensions?.height || 600;

  if (loading) {
    return (
      <Box display="flex" justifyContent="center" alignItems="center" minHeight={400}>
        <CircularProgress />
      </Box>
    );
  }

  return (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* Toolbar */}
      <Paper sx={{ p: 1, mb: 1, display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        {/* Zoom controls */}
        <Box display="flex" alignItems="center" gap={0.5}>
          <IconButton size="small" onClick={handleZoomOut}>
            <ZoomOutIcon />
          </IconButton>
          <Typography variant="body2" sx={{ minWidth: 50, textAlign: 'center' }}>
            {Math.round(zoom * 100)}%
          </Typography>
          <IconButton size="small" onClick={handleZoomIn}>
            <ZoomInIcon />
          </IconButton>
          <IconButton size="small" onClick={handleFitScreen}>
            <FitScreenIcon />
          </IconButton>
        </Box>

        <Divider orientation="vertical" flexItem sx={{ mx: 1 }} />

        {/* Tools */}
        <ToggleButtonGroup
          size="small"
          value={activeTool}
          exclusive
          onChange={(e, v) => v && setActiveTool(v)}
        >
          <ToggleButton value="select">
            <Tooltip title="Select">
              <EditIcon fontSize="small" />
            </Tooltip>
          </ToggleButton>
          <ToggleButton value="pan">
            <Tooltip title="Pan">
              <LayersIcon fontSize="small" />
            </Tooltip>
          </ToggleButton>
        </ToggleButtonGroup>

        <Divider orientation="vertical" flexItem sx={{ mx: 1 }} />

        {/* Grid controls */}
        <Tooltip title={showGrid ? 'Hide Grid' : 'Show Grid'}>
          <IconButton size="small" onClick={() => setShowGrid(!showGrid)}>
            <GridIcon color={showGrid ? 'primary' : 'inherit'} />
          </IconButton>
        </Tooltip>

        <Divider orientation="vertical" flexItem sx={{ mx: 1 }} />

        {/* History */}
        <IconButton size="small" onClick={undo} disabled={historyIndex <= 0 || readOnly}>
          <UndoIcon />
        </IconButton>
        <IconButton size="small" onClick={redo} disabled={historyIndex >= history.length - 1 || readOnly}>
          <RedoIcon />
        </IconButton>

        <Divider orientation="vertical" flexItem sx={{ mx: 1 }} />

        {/* Actions */}
        <Tooltip title="Auto Arrange">
          <IconButton size="small" onClick={autoArrange} disabled={readOnly}>
            <AutoArrangeIcon />
          </IconButton>
        </Tooltip>

        <Tooltip title={isLocked ? 'Unlock' : 'Lock'}>
          <IconButton size="small" onClick={() => setIsLocked(!isLocked)}>
            {isLocked ? <LockIcon /> : <LockOpenIcon />}
          </IconButton>
        </Tooltip>

        <Box sx={{ flexGrow: 1 }} />

        {/* Save button */}
        <Button
          variant="contained"
          startIcon={saving ? <CircularProgress size={16} /> : <SaveIcon />}
          onClick={saveFloorPlan}
          disabled={readOnly || saving}
        >
          Save
        </Button>
      </Paper>

      {/* Canvas Container */}
      <Paper
        ref={containerRef}
        sx={{
          flexGrow: 1,
          overflow: 'hidden',
          position: 'relative',
          backgroundColor: theme.palette.grey[100],
          cursor: activeTool === 'pan' ? 'grab' : 'default'
        }}
        onContextMenu={handleContextMenu}
      >
        {/* Canvas */}
        <Box
          ref={canvasRef}
          sx={{
            position: 'absolute',
            width: canvasWidth,
            height: canvasHeight,
            backgroundColor: '#fff',
            transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})`,
            transformOrigin: '0 0',
            boxShadow: 2,
            backgroundImage: showGrid
              ? `linear-gradient(to right, ${theme.palette.grey[200]} 1px, transparent 1px),
                 linear-gradient(to bottom, ${theme.palette.grey[200]} 1px, transparent 1px)`
              : 'none',
            backgroundSize: showGrid ? `${gridSize}px ${gridSize}px` : 'auto'
          }}
          onMouseDown={handleCanvasMouseDown}
          onMouseMove={handleCanvasMouseMove}
          onMouseUp={handleCanvasMouseUp}
          onMouseLeave={handleCanvasMouseUp}
        >
          {/* Zones Layer */}
          {layerVisibility.zones && zones.map((zone) => (
            <Box
              key={zone.id}
              sx={{
                position: 'absolute',
                left: zone.bounds?.x || 0,
                top: zone.bounds?.y || 0,
                width: zone.bounds?.width || 100,
                height: zone.bounds?.height || 100,
                backgroundColor: zone.color || '#e3f2fd',
                opacity: 0.3,
                border: selectedElement?.id === zone.id ? '2px solid #1976d2' : '1px dashed #90caf9',
                borderRadius: 1
              }}
            >
              {zone.label && (
                <Typography
                  variant="caption"
                  sx={{
                    position: 'absolute',
                    top: 4,
                    left: 4,
                    fontWeight: 600
                  }}
                >
                  {zone.label}
                </Typography>
              )}
            </Box>
          ))}

          {/* Static Elements Layer */}
          {layerVisibility.staticElements && staticElements.map((elem) => (
            <Box
              key={elem.id}
              sx={{
                position: 'absolute',
                left: elem.position?.x || 0,
                top: elem.position?.y || 0,
                width: elem.style?.width || 100,
                height: elem.style?.height || 80,
                backgroundColor: elem.style?.backgroundColor || '#f5f5f5',
                border: `${elem.style?.borderWidth || 1}px solid ${elem.style?.borderColor || '#bdbdbd'}`,
                borderRadius: elem.type === 'circle' ? '50%' : `${elem.style?.borderRadius || 4}px`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'move',
                outline: selectedElement?.id === elem.id ? '2px solid #1976d2' : 'none'
              }}
            >
              {elem.label && (
                <Typography variant="body2" sx={{ fontSize: elem.style?.fontSize || 14 }}>
                  {elem.label}
                </Typography>
              )}
            </Box>
          ))}

          {/* Devices Layer */}
          {layerVisibility.devices && devicePlacements.map((dp) => {
            const status = getDeviceStatus(dp.deviceId);
            const device = devices.find(d => d.deviceId === dp.deviceId);
            const style = dp.style || DEFAULT_STYLES.device;

            return (
              <Box
                key={dp.deviceId}
                sx={{
                  position: 'absolute',
                  left: dp.position?.x || 0,
                  top: dp.position?.y || 0,
                  width: style.width,
                  height: style.height,
                  backgroundColor: style.backgroundColor,
                  border: `${style.borderWidth}px solid ${STATUS_COLORS[status] || style.borderColor}`,
                  borderRadius: `${style.borderRadius}px`,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'move',
                  transform: `rotate(${dp.rotation || 0}deg)`,
                  outline: selectedElement?.deviceId === dp.deviceId ? '2px solid #1976d2' : 'none',
                  transition: 'border-color 0.3s',
                  '&:hover': {
                    boxShadow: 2
                  }
                }}
              >
                <ComputerIcon sx={{ color: STATUS_COLORS[status], fontSize: 24 }} />
                {layerVisibility.labels && (
                  <Typography
                    variant="caption"
                    sx={{
                      fontSize: 10,
                      textAlign: 'center',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      maxWidth: style.width - 8,
                      mt: 0.5
                    }}
                  >
                    {dp.label || device?.name || dp.deviceId.slice(-6)}
                  </Typography>
                )}
                {/* Status indicator dot */}
                <Box
                  sx={{
                    position: 'absolute',
                    top: 4,
                    right: 4,
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    backgroundColor: STATUS_COLORS[status]
                  }}
                />
              </Box>
            );
          })}
        </Box>

        {/* SpeedDial for adding elements */}
        {!readOnly && (
          <SpeedDial
            ariaLabel="Add elements"
            sx={{ position: 'absolute', bottom: 16, right: 16 }}
            icon={<SpeedDialIcon />}
          >
            <SpeedDialAction
              icon={<ComputerIcon />}
              tooltipTitle="Add Device"
              onClick={() => setAddDeviceOpen(true)}
            />
            <SpeedDialAction
              icon={<RectangleIcon />}
              tooltipTitle="Add Rectangle"
              onClick={() => addStaticElement('rectangle')}
            />
            <SpeedDialAction
              icon={<CircleIcon />}
              tooltipTitle="Add Circle"
              onClick={() => addStaticElement('circle')}
            />
            <SpeedDialAction
              icon={<TextIcon />}
              tooltipTitle="Add Text Label"
              onClick={() => addStaticElement('text')}
            />
          </SpeedDial>
        )}

        {/* Layer visibility panel */}
        <Paper
          sx={{
            position: 'absolute',
            top: 8,
            right: 8,
            p: 1,
            display: 'flex',
            flexDirection: 'column',
            gap: 0.5
          }}
        >
          <Typography variant="caption" fontWeight={600}>Layers</Typography>
          {Object.entries(layerVisibility).map(([layer, visible]) => (
            <Box
              key={layer}
              display="flex"
              alignItems="center"
              justifyContent="space-between"
              sx={{ cursor: 'pointer' }}
              onClick={() => setLayerVisibility(prev => ({ ...prev, [layer]: !visible }))}
            >
              <Typography variant="caption" sx={{ textTransform: 'capitalize' }}>
                {layer}
              </Typography>
              {visible ? <VisibilityIcon fontSize="small" /> : <VisibilityOffIcon fontSize="small" />}
            </Box>
          ))}
        </Paper>
      </Paper>

      {/* Selected element info */}
      {selectedElement && (
        <Paper sx={{ p: 1, mt: 1, display: 'flex', alignItems: 'center', gap: 2 }}>
          <Typography variant="body2">
            Selected: <strong>
              {selectedType === 'device' 
                ? (selectedElement.label || selectedElement.deviceId)
                : (selectedElement.label || selectedElement.type)}
            </strong>
          </Typography>
          <Typography variant="body2" color="textSecondary">
            Position: ({selectedElement.position?.x || 0}, {selectedElement.position?.y || 0})
          </Typography>
          <Box sx={{ flexGrow: 1 }} />
          <Button
            size="small"
            startIcon={<EditIcon />}
            onClick={() => setPropertiesOpen(true)}
            disabled={readOnly}
          >
            Properties
          </Button>
          <Button
            size="small"
            color="error"
            startIcon={<DeleteIcon />}
            onClick={deleteSelected}
            disabled={readOnly}
          >
            Delete
          </Button>
        </Paper>
      )}

      {/* Context Menu */}
      <Menu
        open={contextMenu !== null}
        onClose={() => setContextMenu(null)}
        anchorReference="anchorPosition"
        anchorPosition={
          contextMenu !== null
            ? { top: contextMenu.y, left: contextMenu.x }
            : undefined
        }
      >
        <MenuItem onClick={() => { addStaticElement('rectangle'); setContextMenu(null); }}>
          Add Rectangle
        </MenuItem>
        <MenuItem onClick={() => { addStaticElement('circle'); setContextMenu(null); }}>
          Add Circle
        </MenuItem>
        <MenuItem onClick={() => { addStaticElement('text'); setContextMenu(null); }}>
          Add Text Label
        </MenuItem>
        <Divider />
        <MenuItem onClick={() => { setAddDeviceOpen(true); setContextMenu(null); }}>
          Add Device
        </MenuItem>
      </Menu>

      {/* Add Device Dialog */}
      <Dialog open={addDeviceOpen} onClose={() => setAddDeviceOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>Add Device to Floor Plan</DialogTitle>
        <DialogContent>
          <Box sx={{ mt: 1 }}>
            {devices.filter(d => !devicePlacements.find(dp => dp.deviceId === d.deviceId)).map((device) => (
              <Paper
                key={device.deviceId}
                sx={{
                  p: 2,
                  mb: 1,
                  cursor: 'pointer',
                  '&:hover': { backgroundColor: 'action.hover' }
                }}
                onClick={() => addDeviceToFloorPlan(device)}
              >
                <Box display="flex" alignItems="center" gap={2}>
                  <ComputerIcon sx={{ color: STATUS_COLORS[device.status || 'offline'] }} />
                  <Box>
                    <Typography variant="body1">{device.name || device.deviceId}</Typography>
                    <Typography variant="caption" color="textSecondary">
                      {device.ip} • {device.status}
                    </Typography>
                  </Box>
                </Box>
              </Paper>
            ))}
            {devices.filter(d => !devicePlacements.find(dp => dp.deviceId === d.deviceId)).length === 0 && (
              <Typography color="textSecondary" textAlign="center" py={2}>
                All devices are already on the floor plan
              </Typography>
            )}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAddDeviceOpen(false)}>Cancel</Button>
        </DialogActions>
      </Dialog>

      {/* Snackbar */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={3000}
        onClose={() => setSnackbar({ ...snackbar, open: false })}
      >
        <Alert severity={snackbar.severity} onClose={() => setSnackbar({ ...snackbar, open: false })}>
          {snackbar.message}
        </Alert>
      </Snackbar>
    </Box>
  );
};

export default FloorPlanDesigner;
