import React from 'react';
import {
  Box, Grid, Card, CardContent, Typography, Chip, Button,
  Tooltip, LinearProgress, Paper,
} from '@mui/material';
import MapIcon from '@mui/icons-material/Map';
import MeetingRoomIcon from '@mui/icons-material/MeetingRoom';
import ComputerIcon from '@mui/icons-material/Computer';
import SchoolIcon from '@mui/icons-material/School';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';

/**
 * LabMapView - Spatial floor-plan style view showing devices grouped by lab.
 * Each lab is a "room" card with device dots inside showing online/offline status.
 */
export default function LabMapView({ devices, selected, onSelect, onDeviceClick, onQuickAction, labs }) {
  const labGroups = React.useMemo(() => {
    const groups = {};
    const unassigned = [];
    devices.forEach(d => {
      const lab = d.lab || '';
      if (!lab) {
        unassigned.push(d);
      } else {
        if (!groups[lab]) groups[lab] = [];
        groups[lab].push(d);
      }
    });
    const sortedLabs = Object.keys(groups).sort();
    const result = sortedLabs.map(lab => ({ lab, devices: groups[lab] }));
    if (unassigned.length > 0) {
      result.push({ lab: 'Unassigned', devices: unassigned });
    }
    return result;
  }, [devices]);

  const labStats = React.useMemo(() => {
    return labGroups.map(({ lab, devices: devs }) => {
      const online = devs.filter(d => d.isOnline).length;
      const offline = devs.length - online;
      const examMode = devs.filter(d => d.examMode).length;
      const onlineDevs = devs.filter(d => d.isOnline);
      const avgCpu = onlineDevs.length > 0
        ? Math.round(onlineDevs.reduce((s, d) => s + (d.cpu || 0), 0) / onlineDevs.length)
        : 0;
      const avgMem = onlineDevs.length > 0
        ? Math.round(onlineDevs.reduce((s, d) => s + (d.memory || 0), 0) / onlineDevs.length)
        : 0;
      return { lab, total: devs.length, online, offline, examMode, avgCpu, avgMem, devices: devs };
    });
  }, [labGroups]);

  return (
    <Box sx={{ flex: 1 }}>
      {/* Summary Banner */}
      <Paper sx={{ p: 2, mb: 3, display: 'flex', gap: 3, flexWrap: 'wrap', alignItems: 'center' }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <MapIcon color="primary" />
          <Typography variant="h6" sx={{ fontWeight: 600 }}>Lab Map</Typography>
        </Box>
        <Chip label={`${devices.length} devices`} size="small" />
        <Chip label={`${devices.filter(d => d.isOnline).length} online`} color="success" size="small" />
        <Chip label={`${devices.filter(d => !d.isOnline).length} offline`} color="error" size="small" variant="outlined" />
        <Chip label={`${labGroups.length} labs`} color="primary" size="small" variant="outlined" />
      </Paper>

      {/* Lab Room Cards */}
      <Grid container spacing={3}>
        {labStats.map(({ lab, total, online, offline, examMode, avgCpu, avgMem, devices: labDevices }) => (
          <Grid key={lab} size={{ xs: 12, sm: 6, lg: 4 }}>
            <Card
              sx={{
                height: '100%',
                border: '2px solid',
                borderColor: online > 0 ? 'success.main' : 'divider',
                borderRadius: 2,
                overflow: 'hidden',
                transition: 'box-shadow 0.2s',
                '&:hover': { boxShadow: 6 },
              }}
            >
              <Box
                sx={{
                  p: 2,
                  bgcolor: online > 0 ? 'success.dark' : 'grey.800',
                  color: 'white',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                  <MeetingRoomIcon />
                  <Typography variant="h6" sx={{ fontWeight: 700 }}>{lab}</Typography>
                </Box>
                <Box sx={{ display: 'flex', gap: 0.5 }}>
                  <Chip label={`${online}/${total}`} size="small" sx={{ bgcolor: 'rgba(255,255,255,0.2)', color: 'white', fontWeight: 600 }} />
                  {examMode > 0 && (
                    <Chip icon={<SchoolIcon sx={{ color: 'white !important', fontSize: 14 }} />} label={examMode} size="small" sx={{ bgcolor: 'warning.main', color: 'white', fontWeight: 600 }} />
                  )}
                </Box>
              </Box>

              <CardContent sx={{ p: 2 }}>
                {online > 0 && (
                  <Box sx={{ mb: 2 }}>
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                      <Typography variant="caption" color="text.secondary">Avg CPU</Typography>
                      <Typography variant="caption" color="text.secondary">{avgCpu}%</Typography>
                    </Box>
                    <LinearProgress variant="determinate" value={avgCpu} color={avgCpu > 80 ? 'error' : avgCpu > 60 ? 'warning' : 'primary'} sx={{ height: 6, borderRadius: 3, mb: 1 }} />
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 0.5 }}>
                      <Typography variant="caption" color="text.secondary">Avg Memory</Typography>
                      <Typography variant="caption" color="text.secondary">{avgMem}%</Typography>
                    </Box>
                    <LinearProgress variant="determinate" value={avgMem} color={avgMem > 80 ? 'error' : avgMem > 60 ? 'warning' : 'primary'} sx={{ height: 6, borderRadius: 3 }} />
                  </Box>
                )}

                <Box
                  sx={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 0.75,
                    p: 1.5,
                    bgcolor: 'action.hover',
                    borderRadius: 2,
                    minHeight: 60,
                    maxHeight: 240,
                    overflowY: 'auto',
                  }}
                >
                  {labDevices.map(device => {
                    const isSelected = selected.includes(device._id);
                    return (
                      <Tooltip
                        key={device._id}
                        title={
                          <Box>
                            <Typography variant="body2" sx={{ fontWeight: 'bold' }}>{device.name}</Typography>
                            {device.assignedTo && <Typography variant="caption" sx={{ display: 'block', color: 'primary.main' }}>{device.assignedTo}</Typography>}
                            <Typography variant="caption" sx={{ display: 'block' }}>IP: {device.ip}</Typography>
                            <Typography variant="caption" sx={{ display: 'block' }}>Status: {device.isOnline ? 'Online' : 'Offline'}</Typography>
                            {device.isOnline && (
                              <>
                                <Typography variant="caption" sx={{ display: 'block' }}>CPU: {device.cpu || 0}% | RAM: {device.memory || 0}%</Typography>
                                {device.activeWindow?.app && (
                                  <Typography variant="caption" sx={{ display: 'block' }}>App: {device.activeWindow.app}</Typography>
                                )}
                              </>
                            )}
                            {device.examMode && (
                              <Typography variant="caption" color="warning.main" sx={{ display: 'block' }}>Exam Mode</Typography>
                            )}
                          </Box>
                        }
                        arrow
                        placement="top"
                      >
                        <Box
                          onClick={(e) => {
                            e.stopPropagation();
                            if (e.ctrlKey || e.metaKey) {
                              onSelect(device._id);
                            } else {
                              onDeviceClick(device);
                            }
                          }}
                          sx={{
                            width: 40,
                            height: 40,
                            borderRadius: 1,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            bgcolor: isSelected ? 'primary.main' : device.isOnline ? device.examMode ? 'warning.dark' : 'success.main' : 'grey.600',
                            color: 'white',
                            cursor: 'pointer',
                            fontSize: '0.65rem',
                            fontWeight: 600,
                            transition: 'all 0.15s',
                            border: isSelected ? '2px solid' : '1px solid transparent',
                            borderColor: isSelected ? 'primary.light' : 'transparent',
                            '&:hover': { transform: 'scale(1.15)', boxShadow: 3, zIndex: 1 },
                            position: 'relative',
                          }}
                        >
                          <ComputerIcon sx={{ fontSize: 18 }} />
                          {device.isOnline && (
                            <FiberManualRecordIcon
                              sx={{
                                position: 'absolute',
                                top: -3,
                                right: -3,
                                fontSize: 10,
                                color: 'lime',
                                animation: 'pulse 2s infinite',
                                '@keyframes pulse': {
                                  '0%': { opacity: 1 },
                                  '50%': { opacity: 0.4 },
                                  '100%': { opacity: 1 },
                                },
                              }}
                            />
                          )}
                        </Box>
                      </Tooltip>
                    );
                  })}
                </Box>

                <Box sx={{ mt: 1.5, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <Typography variant="caption" color="text.secondary">
                    {online} online · {offline} offline
                  </Typography>
                  <Button
                    size="small"
                    variant="text"
                    onClick={() => {
                      labDevices.filter(d => d.isOnline).forEach(d => {
                        if (!selected.includes(d._id)) onSelect(d._id);
                      });
                    }}
                  >
                    Select Lab
                  </Button>
                </Box>
              </CardContent>
            </Card>
          </Grid>
        ))}
      </Grid>

      {/* Legend */}
      <Paper sx={{ p: 1.5, mt: 3, display: 'flex', gap: 3, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center' }}>
        <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>Legend:</Typography>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Box sx={{ width: 14, height: 14, bgcolor: 'success.main', borderRadius: 0.5 }} />
          <Typography variant="caption">Online</Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Box sx={{ width: 14, height: 14, bgcolor: 'grey.600', borderRadius: 0.5 }} />
          <Typography variant="caption">Offline</Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Box sx={{ width: 14, height: 14, bgcolor: 'warning.dark', borderRadius: 0.5 }} />
          <Typography variant="caption">Exam Mode</Typography>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <Box sx={{ width: 14, height: 14, bgcolor: 'primary.main', borderRadius: 0.5 }} />
          <Typography variant="caption">Selected</Typography>
        </Box>
        <Typography variant="caption" color="text.secondary">Ctrl+Click to select · Click to view details</Typography>
      </Paper>
    </Box>
  );
}
