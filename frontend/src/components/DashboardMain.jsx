import React from 'react';
import {
  Box, Typography, TextField, Checkbox, FormControlLabel, FormControl,
  InputLabel, Select, MenuItem, InputAdornment, Tooltip, IconButton,
  Chip, Grid, CircularProgress,
} from '@mui/material';
import { Suspense, lazy } from 'react';
import SearchIcon from '@mui/icons-material/Search';
import GridViewIcon from '@mui/icons-material/GridView';
import MapIcon from '@mui/icons-material/Map';
import SecurityWidget from './SecurityWidget';
import ExamControls from './ExamControls';
import LabMapView from './LabMapView';
import { MemoizedDeviceCard } from './DeviceCard';

// Lazy load VirtualizedDeviceGrid for performance with 100+ devices
const VirtualizedDeviceGrid = lazy(() => import('./VirtualizedDeviceGrid'));
const VIRTUALIZATION_THRESHOLD = 50;

export default function DashboardMain({ devices, selected, onSelect, onSelectAll, allSelected, labFilter, setLabFilter, search, setSearch, groupFilter, setGroupFilter, onDeviceClick, onQuickAction, labs, role }) {
  const [viewMode, setViewMode] = React.useState(() => {
    try { return localStorage.getItem('labmonitor_viewMode') || 'grid'; } catch (err) { console.debug('DashboardMain localStorage getItem failed', err); return 'grid'; }
  });

  React.useEffect(() => {
    try { localStorage.setItem('labmonitor_viewMode', viewMode); } catch (err) { console.debug('DashboardMain localStorage setItem failed', err); }
  }, [viewMode]);

  const [debouncedSearch, setDebouncedSearch] = React.useState(search);
  
  React.useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);
  
  const filteredDevices = React.useMemo(() => {
    return devices.filter(d => {
      if (debouncedSearch) {
        const q = debouncedSearch.toLowerCase();
        const nameMatch = (d.name || d.hostname || '').toLowerCase().includes(q);
        const ipMatch = (d.ip || d.ipAddress || '').includes(q);
        const userMatch = (d.currentUser || '').toLowerCase().includes(q);
        if (!nameMatch && !ipMatch && !userMatch) return false;
      }
      if (groupFilter && d.group !== groupFilter) return false;
      if (labFilter && d.lab !== labFilter) return false;
      return true;
    });
  }, [devices, debouncedSearch, groupFilter, labFilter]);

  return (
    <Box sx={{ flex: 1 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', mb: 2, gap: { xs: 1, sm: 2 }, flexWrap: 'wrap' }}>
        <FormControlLabel
          control={<Checkbox checked={allSelected} onChange={onSelectAll} />}
          label={`Select All (${selected.length})`}
        />
        <TextField
          size="small"
          placeholder="Search by name or IP"
          value={search}
          onChange={e => setSearch(e.target.value)}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon />
              </InputAdornment>
            ),
          }}
          sx={{ width: { xs: '100%', sm: 250 }, minWidth: { xs: 'auto', sm: 250 } }}
        />
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <FormControl size="small" sx={{ minWidth: { xs: '100%', sm: 160 }, width: { xs: '100%', sm: 'auto' } }}>
            <InputLabel id="lab-filter-label">Lab</InputLabel>
            <Select labelId="lab-filter-label" value={labFilter} label="Lab" onChange={e => setLabFilter(e.target.value)}>
              <MenuItem value="">All Labs</MenuItem>
              {labs.map(l => (
                <MenuItem key={l} value={l}>{l}</MenuItem>
              ))}
            </Select>
          </FormControl>
          <FormControl size="small" sx={{ minWidth: { xs: '100%', sm: 160 }, width: { xs: '100%', sm: 'auto' } }}>
            <InputLabel id="group-filter-label">Group</InputLabel>
            <Select labelId="group-filter-label" value={groupFilter} label="Group" onChange={e => setGroupFilter(e.target.value)}>
              <MenuItem value="">All Groups</MenuItem>
              {Array.from(new Set(devices.map(d => d.group).filter(Boolean))).sort().map(g => (
                <MenuItem key={g} value={g}>{g}</MenuItem>
              ))}
            </Select>
          </FormControl>
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, ml: { xs: 0, sm: 'auto' }, flexWrap: 'wrap', width: { xs: '100%', sm: 'auto' } }}>
          <Box sx={{ display: 'flex', border: '1px solid', borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
            <Tooltip title="Grid View">
              <IconButton
                size="small"
                onClick={() => setViewMode('grid')}
                sx={{
                  borderRadius: 0,
                  bgcolor: viewMode === 'grid' ? 'primary.main' : 'transparent',
                  color: viewMode === 'grid' ? 'white' : 'text.secondary',
                  '&:hover': { bgcolor: viewMode === 'grid' ? 'primary.dark' : 'action.hover' },
                  px: 1.5,
                }}
              >
                <GridViewIcon fontSize="small" />
              </IconButton>
            </Tooltip>
            <Tooltip title="Map View">
              <IconButton
                size="small"
                onClick={() => setViewMode('map')}
                sx={{
                  borderRadius: 0,
                  bgcolor: viewMode === 'map' ? 'primary.main' : 'transparent',
                  color: viewMode === 'map' ? 'white' : 'text.secondary',
                  '&:hover': { bgcolor: viewMode === 'map' ? 'primary.dark' : 'action.hover' },
                  px: 1.5,
                }}
              >
                <MapIcon fontSize="small" />
              </IconButton>
            </Tooltip>
          </Box>
          <SecurityWidget />
          <ExamControls selected={selected} devices={devices} />
        </Box>
      </Box>

      <Box sx={{ mb: 2, display: 'flex', gap: 1, alignItems: 'center' }}>
        <Typography variant="body2" color="text.secondary">
          Showing {filteredDevices.length} of {devices.length} devices
        </Typography>
        {filteredDevices.filter(d => d.isOnline).length > 0 && (
          <Chip label={`${filteredDevices.filter(d => d.isOnline).length} online`} size="small" color="success" variant="outlined" />
        )}
      </Box>

      {filteredDevices.length === 0 ? (
        <Box sx={{ textAlign: 'center', mt: 8, color: 'text.secondary' }}>
          <Typography variant="h6">No devices match your filters</Typography>
          <Typography variant="body2">Try adjusting your search or filter criteria.</Typography>
        </Box>
      ) : viewMode === 'map' ? (
        <LabMapView
          devices={filteredDevices}
          selected={selected}
          onSelect={onSelect}
          onDeviceClick={onDeviceClick}
          onQuickAction={onQuickAction}
          labs={labs}
        />
      ) : filteredDevices.length > VIRTUALIZATION_THRESHOLD ? (
        <Suspense fallback={
          <Box sx={{ display: 'flex', justifyContent: 'center', mt: 4 }}>
            <CircularProgress />
          </Box>
        }>
          <VirtualizedDeviceGrid
            devices={filteredDevices}
            selected={selected}
            onSelect={onSelect}
            onDeviceClick={onDeviceClick}
            onQuickAction={onQuickAction}
          />
        </Suspense>
      ) : (
        <Grid container spacing={{ xs: 1.5, sm: 3 }}>
          {filteredDevices.map(device => (
            <MemoizedDeviceCard 
              key={device._id} 
              device={device} 
              selected={selected.includes(device._id)}
              onSelect={onSelect}
              onDeviceClick={onDeviceClick}
              onQuickAction={onQuickAction}
              userRole={role}
            />
          ))}
        </Grid>
      )}
    </Box>
  );
}
