/**
 * Enterprise Dashboard Container
 * Main container component integrating all enterprise features
 * Provides unified navigation and context for enterprise modules
 */

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Box,
  Drawer,
  AppBar,
  Toolbar,
  Typography,
  IconButton,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Divider,
  Badge,
  Avatar,
  Menu,
  MenuItem,
  Chip,
  useTheme,
  useMediaQuery,
  Collapse,
  Tooltip,
  CircularProgress,
  Alert
} from '@mui/material';
import {
  Menu as MenuIcon,
  Dashboard as DashboardIcon,
  Devices as DevicesIcon,
  Computer as ComputerIcon,
  Settings as SettingsIcon,
  People as PeopleIcon,
  Schedule as ScheduleIcon,
  Assessment as AssessmentIcon,
  Security as SecurityIcon,
  Storage as StorageIcon,
  Wifi as WifiIcon,
  WifiOff as WifiOffIcon,
  ExpandLess,
  ExpandMore,
  Notifications as NotificationsIcon,
  AccountCircle as AccountCircleIcon,
  Logout as LogoutIcon,
  Brush as BrushIcon,
  Map as MapIcon,
  Terminal as TerminalIcon,
  FileCopy as FileCopyIcon,
  HealthAndSafety as HealthIcon,
  EventAvailable as AttendanceIcon,
  Usb as UsbIcon,
  Cast as BroadcastIcon,
  School as SchoolIcon,
  AdminPanelSettings as AdminIcon
} from '@mui/icons-material';
import { useNavigate, useLocation, Outlet } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useEnterpriseTheme } from '../../contexts/EnterpriseThemeContext';
import axios from 'axios';

const DRAWER_WIDTH = 280;
const COLLAPSED_DRAWER_WIDTH = 72;

// Navigation structure for enterprise features
const getNavigationItems = (userRole, features = {}) => {
  const items = [
    {
      id: 'dashboard',
      label: 'Dashboard',
      icon: <DashboardIcon />,
      path: '/dashboard',
      roles: ['admin', 'assistant', 'superadmin']
    },
    {
      id: 'devices',
      label: 'Device Management',
      icon: <DevicesIcon />,
      roles: ['admin', 'assistant', 'superadmin'],
      children: [
        { id: 'all-devices', label: 'All Devices', path: '/devices', icon: <ComputerIcon /> },
        { id: 'device-groups', label: 'Device Groups', path: '/devices/groups', icon: <StorageIcon /> },
        { id: 'device-health', label: 'Health Status', path: '/devices/health', icon: <HealthIcon />, feature: 'health_monitoring' }
      ]
    },
    {
      id: 'labs',
      label: 'Lab Management',
      icon: <SchoolIcon />,
      roles: ['admin', 'superadmin'],
      children: [
        { id: 'all-labs', label: 'All Labs', path: '/labs', icon: <SchoolIcon /> },
        { id: 'floor-plans', label: 'Floor Plans', path: '/labs/floor-plans', icon: <MapIcon />, feature: 'floor_plans' },
        { id: 'schedules', label: 'Schedules', path: '/labs/schedules', icon: <ScheduleIcon />, feature: 'attendance' }
      ]
    },
    {
      id: 'monitoring',
      label: 'Monitoring',
      icon: <AssessmentIcon />,
      roles: ['admin', 'assistant', 'superadmin'],
      children: [
        { id: 'live-view', label: 'Live View', path: '/monitoring/live', icon: <WifiIcon /> },
        { id: 'broadcasts', label: 'Broadcasts', path: '/monitoring/broadcasts', icon: <BroadcastIcon />, feature: 'broadcasts' },
        { id: 'screenshots', label: 'Screenshots', path: '/monitoring/screenshots', icon: <FileCopyIcon /> }
      ]
    },
    {
      id: 'attendance',
      label: 'Attendance',
      icon: <AttendanceIcon />,
      path: '/attendance',
      roles: ['admin', 'assistant', 'superadmin'],
      feature: 'attendance'
    },
    {
      id: 'remote-tools',
      label: 'Remote Tools',
      icon: <TerminalIcon />,
      roles: ['admin', 'superadmin'],
      children: [
        { id: 'terminal', label: 'Web Terminal', path: '/tools/terminal', icon: <TerminalIcon />, feature: 'remote_terminal' },
        { id: 'file-distribution', label: 'File Distribution', path: '/tools/files', icon: <FileCopyIcon />, feature: 'file_distribution' },
        { id: 'remote-commands', label: 'Commands', path: '/tools/commands', icon: <SecurityIcon />, feature: 'remote_commands' }
      ]
    },
    {
      id: 'security',
      label: 'Security',
      icon: <SecurityIcon />,
      roles: ['admin', 'superadmin'],
      children: [
        { id: 'exam-mode', label: 'Exam Mode', path: '/security/exam', icon: <SecurityIcon />, feature: 'exam_mode' },
        { id: 'peripherals', label: 'Peripheral Control', path: '/security/peripherals', icon: <UsbIcon />, feature: 'peripheral_control' },
        { id: 'audit-logs', label: 'Audit Logs', path: '/security/audit', icon: <AssessmentIcon />, feature: 'audit_logs' }
      ]
    },
    {
      id: 'users',
      label: 'User Management',
      icon: <PeopleIcon />,
      path: '/users',
      roles: ['admin', 'superadmin']
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: <SettingsIcon />,
      roles: ['admin', 'superadmin'],
      children: [
        { id: 'general', label: 'General', path: '/settings/general', icon: <SettingsIcon /> },
        { id: 'branding', label: 'Branding', path: '/settings/branding', icon: <BrushIcon />, feature: 'custom_branding' },
        { id: 'data-retention', label: 'Data Retention', path: '/settings/retention', icon: <StorageIcon /> },
        { id: 'integrations', label: 'Integrations', path: '/settings/integrations', icon: <WifiIcon />, feature: 'api_access' }
      ]
    }
  ];

  // Filter by role and feature availability
  return items
    .filter(item => item.roles.includes(userRole))
    .map(item => {
      if (item.children) {
        item.children = item.children.filter(child => 
          !child.feature || features[child.feature]
        );
      }
      return item;
    })
    .filter(item => !item.feature || features[item.feature]);
};

const EnterpriseDashboard = () => {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('md'));
  const navigate = useNavigate();
  const location = useLocation();
  const { user, logout } = useAuth();
  const { theme: enterpriseTheme, logo } = useEnterpriseTheme();

  // State
  const [drawerOpen, setDrawerOpen] = useState(!isMobile);
  const [drawerCollapsed, setDrawerCollapsed] = useState(false);
  const [expandedMenus, setExpandedMenus] = useState({});
  const [anchorEl, setAnchorEl] = useState(null);
  const [notificationAnchor, setNotificationAnchor] = useState(null);
  const [systemStatus, setSystemStatus] = useState({ loading: true, online: 0, total: 0 });
  const [notifications, setNotifications] = useState([]);
  const [features, setFeatures] = useState({});

  // Load organization features
  useEffect(() => {
    const loadFeatures = async () => {
      try {
        const response = await axios.get('/api/analytics/public/features');
        setFeatures(response.data.features || {});
      } catch (error) {
        console.error('Failed to load features:', error);
        // Set default features
        setFeatures({
          basic_monitoring: true,
          screenshots: true,
          remote_commands: true
        });
      }
    };
    loadFeatures();
  }, []);

  // Load system status
  useEffect(() => {
    const loadStatus = async () => {
      try {
        const response = await axios.get('/api/devices/stats');
        setSystemStatus({
          loading: false,
          online: response.data.onlineDevices || response.data.online || 0,
          total: response.data.totalDevices || response.data.total || 0,
          alerts: response.data.alerts || 0
        });
      } catch (error) {
        setSystemStatus({ loading: false, online: 0, total: 0, error: true });
      }
    };

    loadStatus();
    const interval = setInterval(loadStatus, 30000);
    return () => clearInterval(interval);
  }, []);

  // Load notifications
  useEffect(() => {
    const loadNotifications = async () => {
      try {
        const response = await axios.get('/api/notifications?limit=10');
        setNotifications(response.data.notifications || []);
      } catch (error) {
        console.error('Failed to load notifications:', error);
      }
    };
    loadNotifications();
  }, []);

  // Navigation items based on user role
  const navigationItems = useMemo(() => 
    getNavigationItems(user?.role || 'assistant', features),
    [user?.role, features]
  );

  // Handlers
  const handleDrawerToggle = () => {
    if (isMobile) {
      setDrawerOpen(!drawerOpen);
    } else {
      setDrawerCollapsed(!drawerCollapsed);
    }
  };

  const handleMenuExpand = (menuId) => {
    setExpandedMenus(prev => ({
      ...prev,
      [menuId]: !prev[menuId]
    }));
  };

  const handleNavigate = (path) => {
    navigate(path);
    if (isMobile) {
      setDrawerOpen(false);
    }
  };

  const handleLogout = async () => {
    setAnchorEl(null);
    await logout();
    navigate('/login');
  };

  const isPathActive = useCallback((path) => {
    return location.pathname === path || location.pathname.startsWith(path + '/');
  }, [location.pathname]);

  const drawerWidth = drawerCollapsed && !isMobile ? COLLAPSED_DRAWER_WIDTH : DRAWER_WIDTH;

  // Drawer content
  const renderDrawerContent = () => (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* Logo/Brand */}
      <Box
        sx={{
          p: 2,
          display: 'flex',
          alignItems: 'center',
          justifyContent: drawerCollapsed ? 'center' : 'flex-start',
          minHeight: 64,
          borderBottom: `1px solid ${theme.palette.divider}`
        }}
      >
        {logo ? (
          <img 
            src={logo} 
            alt="Logo" 
            style={{ 
              height: 40, 
              maxWidth: drawerCollapsed ? 40 : 160,
              objectFit: 'contain'
            }} 
          />
        ) : (
          !drawerCollapsed && (
            <Typography variant="h6" fontWeight="bold" color="primary">
              LabMonitor
            </Typography>
          )
        )}
      </Box>

      {/* System Status */}
      {!drawerCollapsed && (
        <Box sx={{ p: 2, bgcolor: 'action.hover' }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
            {systemStatus.loading ? (
              <CircularProgress size={20} />
            ) : (
              <>
                <Badge 
                  color={systemStatus.online > 0 ? 'success' : 'error'} 
                  variant="dot"
                >
                  {systemStatus.online > 0 ? <WifiIcon /> : <WifiOffIcon />}
                </Badge>
                <Typography variant="body2">
                  {systemStatus.online} / {systemStatus.total} Online
                </Typography>
              </>
            )}
          </Box>
          {systemStatus.alerts > 0 && (
            <Alert severity="warning" sx={{ py: 0, px: 1 }}>
              {systemStatus.alerts} alerts
            </Alert>
          )}
        </Box>
      )}

      <Divider />

      {/* Navigation */}
      <List sx={{ flex: 1, overflowY: 'auto', py: 1 }}>
        {navigationItems.map((item) => (
          <React.Fragment key={item.id}>
            {item.children ? (
              <>
                <ListItem disablePadding>
                  <ListItemButton
                    onClick={() => handleMenuExpand(item.id)}
                    sx={{ 
                      px: 2,
                      justifyContent: drawerCollapsed ? 'center' : 'flex-start'
                    }}
                  >
                    <ListItemIcon sx={{ minWidth: drawerCollapsed ? 0 : 40 }}>
                      <Tooltip title={drawerCollapsed ? item.label : ''} placement="right">
                        {item.icon}
                      </Tooltip>
                    </ListItemIcon>
                    {!drawerCollapsed && (
                      <>
                        <ListItemText primary={item.label} />
                        {expandedMenus[item.id] ? <ExpandLess /> : <ExpandMore />}
                      </>
                    )}
                  </ListItemButton>
                </ListItem>
                {!drawerCollapsed && (
                  <Collapse in={expandedMenus[item.id]} timeout="auto" unmountOnExit>
                    <List component="div" disablePadding>
                      {item.children.map((child) => (
                        <ListItemButton
                          key={child.id}
                          sx={{ 
                            pl: 4,
                            bgcolor: isPathActive(child.path) ? 'action.selected' : 'transparent'
                          }}
                          onClick={() => handleNavigate(child.path)}
                        >
                          <ListItemIcon sx={{ minWidth: 36 }}>
                            {child.icon}
                          </ListItemIcon>
                          <ListItemText 
                            primary={child.label} 
                            primaryTypographyProps={{ variant: 'body2' }}
                          />
                        </ListItemButton>
                      ))}
                    </List>
                  </Collapse>
                )}
              </>
            ) : (
              <ListItem disablePadding>
                <ListItemButton
                  onClick={() => handleNavigate(item.path)}
                  selected={isPathActive(item.path)}
                  sx={{
                    px: 2,
                    justifyContent: drawerCollapsed ? 'center' : 'flex-start',
                    '&.Mui-selected': {
                      bgcolor: 'primary.main',
                      color: 'primary.contrastText',
                      '&:hover': { bgcolor: 'primary.dark' },
                      '& .MuiListItemIcon-root': { color: 'inherit' }
                    }
                  }}
                >
                  <ListItemIcon sx={{ minWidth: drawerCollapsed ? 0 : 40 }}>
                    <Tooltip title={drawerCollapsed ? item.label : ''} placement="right">
                      {item.icon}
                    </Tooltip>
                  </ListItemIcon>
                  {!drawerCollapsed && <ListItemText primary={item.label} />}
                </ListItemButton>
              </ListItem>
            )}
          </React.Fragment>
        ))}
      </List>

      <Divider />

      {/* User info */}
      {!drawerCollapsed && (
        <Box sx={{ p: 2 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Avatar sx={{ width: 32, height: 32, bgcolor: 'primary.main' }}>
              {user?.username?.[0]?.toUpperCase() || 'U'}
            </Avatar>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="body2" fontWeight="medium" noWrap>
                {user?.username}
              </Typography>
              <Chip 
                label={user?.role} 
                size="small" 
                color="primary" 
                variant="outlined"
                sx={{ height: 20, fontSize: '0.7rem' }}
              />
            </Box>
          </Box>
        </Box>
      )}
    </Box>
  );

  return (
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      {/* App Bar */}
      <AppBar
        position="fixed"
        sx={{
          width: { md: `calc(100% - ${drawerWidth}px)` },
          ml: { md: `${drawerWidth}px` },
          boxShadow: 1,
          bgcolor: 'background.paper',
          color: 'text.primary'
        }}
      >
        <Toolbar>
          <IconButton
            color="inherit"
            edge="start"
            onClick={handleDrawerToggle}
            sx={{ mr: 2 }}
          >
            <MenuIcon />
          </IconButton>

          <Typography variant="h6" noWrap component="div" sx={{ flexGrow: 1 }}>
            {/* Current page title could go here */}
          </Typography>

          {/* Notifications */}
          <IconButton 
            color="inherit"
            onClick={(e) => setNotificationAnchor(e.currentTarget)}
          >
            <Badge badgeContent={notifications.length} color="error">
              <NotificationsIcon />
            </Badge>
          </IconButton>

          {/* User Menu */}
          <IconButton
            onClick={(e) => setAnchorEl(e.currentTarget)}
            color="inherit"
          >
            <AccountCircleIcon />
          </IconButton>
        </Toolbar>
      </AppBar>

      {/* User Menu Popover */}
      <Menu
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={() => setAnchorEl(null)}
      >
        <MenuItem onClick={() => { setAnchorEl(null); navigate('/profile'); }}>
          <ListItemIcon><AccountCircleIcon fontSize="small" /></ListItemIcon>
          Profile
        </MenuItem>
        {user?.role === 'superadmin' && (
          <MenuItem onClick={() => { setAnchorEl(null); navigate('/admin'); }}>
            <ListItemIcon><AdminIcon fontSize="small" /></ListItemIcon>
            Admin Panel
          </MenuItem>
        )}
        <Divider />
        <MenuItem onClick={handleLogout}>
          <ListItemIcon><LogoutIcon fontSize="small" /></ListItemIcon>
          Logout
        </MenuItem>
      </Menu>

      {/* Notifications Menu */}
      <Menu
        anchorEl={notificationAnchor}
        open={Boolean(notificationAnchor)}
        onClose={() => setNotificationAnchor(null)}
        PaperProps={{ sx: { width: 320, maxHeight: 400 } }}
      >
        <Box sx={{ p: 2, borderBottom: `1px solid ${theme.palette.divider}` }}>
          <Typography variant="subtitle1" fontWeight="medium">
            Notifications
          </Typography>
        </Box>
        {notifications.length === 0 ? (
          <Box sx={{ p: 3, textAlign: 'center' }}>
            <Typography color="text.secondary">No notifications</Typography>
          </Box>
        ) : (
          notifications.map((notif, index) => (
            <MenuItem key={index} onClick={() => setNotificationAnchor(null)}>
              <ListItemText
                primary={notif.title}
                secondary={notif.message}
                primaryTypographyProps={{ variant: 'body2' }}
                secondaryTypographyProps={{ variant: 'caption' }}
              />
            </MenuItem>
          ))
        )}
      </Menu>

      {/* Drawer */}
      <Drawer
        variant={isMobile ? 'temporary' : 'permanent'}
        open={isMobile ? drawerOpen : true}
        onClose={() => setDrawerOpen(false)}
        sx={{
          width: drawerWidth,
          flexShrink: 0,
          '& .MuiDrawer-paper': {
            width: drawerWidth,
            boxSizing: 'border-box',
            transition: theme.transitions.create('width', {
              easing: theme.transitions.easing.sharp,
              duration: theme.transitions.duration.enteringScreen
            })
          }
        }}
      >
        {renderDrawerContent()}
      </Drawer>

      {/* Main Content */}
      <Box
        component="main"
        sx={{
          flexGrow: 1,
          p: 3,
          width: { md: `calc(100% - ${drawerWidth}px)` },
          mt: 8,
          bgcolor: 'background.default',
          minHeight: '100vh'
        }}
      >
        <Outlet />
      </Box>
    </Box>
  );
};

export default EnterpriseDashboard;
