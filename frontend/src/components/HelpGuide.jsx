import React, { useState, useMemo } from 'react';
import {
  Drawer, Box, Typography, IconButton, Tabs, Tab, TextField, InputAdornment,
  Accordion, AccordionSummary, AccordionDetails, Chip, Divider, List, ListItem,
  ListItemIcon, ListItemText, Paper, Alert, useTheme, alpha,
} from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import SearchIcon from '@mui/icons-material/Search';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import DashboardIcon from '@mui/icons-material/Dashboard';
import SchoolIcon from '@mui/icons-material/School';
import QuizIcon from '@mui/icons-material/Quiz';
import ListAltIcon from '@mui/icons-material/ListAlt';
import HistoryIcon from '@mui/icons-material/History';
import AssessmentIcon from '@mui/icons-material/Assessment';
import SettingsIcon from '@mui/icons-material/Settings';
import PeopleIcon from '@mui/icons-material/People';
import MeetingRoomIcon from '@mui/icons-material/MeetingRoom';
import CastIcon from '@mui/icons-material/Cast';
import LockIcon from '@mui/icons-material/Lock';
import KeyboardIcon from '@mui/icons-material/Keyboard';
import TipsAndUpdatesIcon from '@mui/icons-material/TipsAndUpdates';
import RocketLaunchIcon from '@mui/icons-material/RocketLaunch';
import DevicesIcon from '@mui/icons-material/Devices';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import GroupWorkIcon from '@mui/icons-material/GroupWork';
import VisibilityIcon from '@mui/icons-material/Visibility';

// ─────────────────────────────────────────────────────
// Help Content Data
// ─────────────────────────────────────────────────────

const GETTING_STARTED = [
  {
    title: 'First-Time Setup',
    icon: <RocketLaunchIcon />,
    content: `Welcome to LabMonitor! Here's how to get started:

1. **Login** with the default credentials: \`admin\` / \`admin\`
2. **Change your password** immediately from Settings → Security
3. **Create Labs** — go to the Labs page and create rooms matching your physical labs (e.g. "Lab A", "Lab B")
4. **Install Agents** — install the LabMonitor Agent on each student PC. Configure it to point to this server's IP
5. **Wait for devices** — once agents are running, devices appear automatically on the Dashboard
6. **Create teacher accounts** — go to Roles page to create accounts for other teachers`,
  },
  {
    title: 'Understanding the Dashboard',
    icon: <DashboardIcon />,
    content: `The Dashboard is your command center:

• **Device Cards** show each connected PC with its name, IP, lab, and a live thumbnail screenshot
• **Green dot** = online, **Red dot** = offline
• **Click a device card** to open its detailed view (CPU, RAM, running processes, command history)
• **Select multiple devices** by clicking the checkboxes on cards, or use **Select All**
• **Filter devices** by lab, name, or IP using the search bar
• **Bulk Actions toolbar** appears when devices are selected — send commands to all at once

**Keyboard shortcut:** Press \`Ctrl+K\` (or \`Cmd+K\` on Mac) to open the Command Palette for quick navigation and commands`,
  },
  {
    title: 'Quick Actions on Devices',
    icon: <DevicesIcon />,
    content: `Right-click any device card to access quick actions:

• **Lock / Unlock** — immediately lock or unlock the student's screen
• **Shutdown / Restart** — shut down or restart the PC (with optional delay and message)
• **View Screen** — open a live screen viewer to see what the student is doing in real-time
• **Take Screenshot** — capture a one-time screenshot
• **Send Message** — display a popup message on the student's screen
• **Kill/Block App** — terminate or block specific applications (Chrome, Discord, Telegram, etc.)
• **Request Roll Number** — ask the student to enter their roll number

**Tip:** Select multiple devices first, then use the floating Bulk Actions toolbar for mass operations`,
  },
];

const FEATURE_GUIDES = [
  {
    id: 'broadcast',
    title: 'Screen Broadcasting',
    icon: <CastIcon />,
    role: 'teacher',
    tags: ['broadcast', 'screen share', 'projection', 'cast', 'present'],
    steps: [
      'Select the devices you want to broadcast to (or use Select All)',
      'Click the "Start Broadcast" button in the top toolbar',
      'Choose your screen/window to share — the system uses WebRTC (SFU) for the best quality',
      'Students will see your screen on their PCs in real-time at up to 40 fps',
      'A live stats chip shows fps, bitrate, and reconnection count while broadcasting',
      'If the SFU server is unavailable, a WebSocket fallback starts automatically',
      'Use the Chat panel to send messages to students during broadcast',
      'Click "Stop Broadcast" when you\'re done',
    ],
    tips: [
      'Broadcasting uses WebRTC via a Selective Forwarding Unit (SFU) on port 4002 for near-native quality',
      'If the SFU is unreachable, a WebSocket/JPEG fallback on port 4000 activates — no action needed',
      'Broadcasting works best on a wired LAN connection for smooth quality',
      'Students cannot close the broadcast overlay — it stays on top',
      'You can chat with students during broadcast using the built-in chat panel',
      'If a student doesn\'t connect, try restarting their agent',
      'Press Ctrl+Shift+H to activate Privacy Shield while projecting the dashboard',
    ],
  },
  {
    id: 'exam-mode',
    title: 'Exam Mode',
    icon: <SchoolIcon />,
    role: 'teacher',
    tags: ['exam', 'test', 'lock', 'restrict', 'block', 'internet', 'usb'],
    steps: [
      'Navigate to the Exam Mode page from the sidebar',
      'Select the devices to put into exam mode (use lab filter or select all)',
      'Set the exam name and duration',
      'Configure restrictions: block internet, USB, printing, task manager, Alt+Tab, screenshots',
      'Use "Quick Add Presets" to block common apps (browsers, messaging, gaming, etc.) or click "Block All"',
      'Click "Start Exam" — devices will enter lockdown immediately',
      'Monitor the exam from the Exam Mode page — see each device\'s status',
      'Extend time if needed, or end the exam early',
    ],
    tips: [
      'Use the "Block All" preset button to instantly block all common non-exam apps',
      'The "Emergency Restore" button in the top bar unlocks ALL devices immediately — use in emergencies only',
      'Students cannot exit exam mode, use Alt+Tab, or access blocked apps during the exam',
      'You can add custom app names to the block list for specialized exams',
      'Exam mode automatically expires when the timer runs out',
    ],
  },
  {
    id: 'mcq-tests',
    title: 'MCQ Tests',
    icon: <QuizIcon />,
    role: 'teacher',
    tags: ['mcq', 'quiz', 'test', 'questions', 'multiple choice', 'assign'],
    steps: [
      'Go to the MCQ Tests page from the sidebar',
      'Click "Create New Test" and fill in the test name and description',
      'Add questions one by one — set the question text, 4 options, and mark the correct answer',
      'Save the test when all questions are added',
      'Click "Assign" on the test — select target labs and/or individual devices',
      'Use "Select All" to assign to all devices, or filter by lab first',
      'Click "Start Test" — students see the test on their screens',
      'Monitor live results from the test monitoring panel',
      'When done, view results/analytics and export to Excel',
    ],
    tips: [
      'You can import tests from JSON format for bulk creation',
      'Copy an existing test to create a variation quickly',
      'Results are saved automatically — view them anytime from the test list',
      'Students see one question at a time with a clean interface',
      'You can print tests for offline use as well',
    ],
  },
  {
    id: 'practicals',
    title: 'Practical Exams',
    icon: <ListAltIcon />,
    role: 'teacher',
    tags: ['practical', 'lab exam', 'coding', 'template', 'whitelist'],
    steps: [
      'Go to the Practicals page from the sidebar',
      'Choose a preset template (DSA, Web Dev, Python, Java, Database, Networking) or create a custom config',
      'Select the devices to include in the practical session',
      'Set the timer and allowed applications (only whitelisted apps can run)',
      'Start the practical — devices are locked to only the allowed apps',
      'Monitor student progress from the live grid view',
      'Students can submit files when they\'re done',
      'End the session when time is up',
    ],
    tips: [
      'Preset templates come with common IDEs and tools pre-configured',
      'You can re-enforce policies mid-session if a student somehow exits',
      'The live monitor grid shows real-time screenshots of all student screens',
      'File submissions are stored on the server for later review',
    ],
  },
  {
    id: 'screen-viewing',
    title: 'Live Screen Viewing',
    icon: <VisibilityIcon />,
    role: 'teacher',
    tags: ['view', 'screen', 'monitor', 'watch', 'spy', 'screenshot', 'live'],
    steps: [
      'From the Dashboard, right-click a device and select "View Screen"',
      'A live screen viewer opens showing the student\'s screen in real-time',
      'The viewer auto-refreshes every 2 seconds (adjustable)',
      'Click fullscreen for a larger view',
      'For monitoring multiple devices at once, select them and click "Live Monitor Grid"',
    ],
    tips: [
      'Screen viewing is silent — students don\'t know when you\'re watching',
      'The grid view supports up to 30+ devices simultaneously',
      'Screenshots are captured as JPEG for fast delivery over the network',
      'You can take a high-quality snapshot at any time from the viewer',
    ],
  },
  {
    id: 'activity-log',
    title: 'Activity Log',
    icon: <HistoryIcon />,
    role: 'all',
    tags: ['activity', 'history', 'log', 'website', 'app', 'usb', 'tamper'],
    steps: [
      'Navigate to Activity Log from the sidebar',
      'Browse activity by category: Websites, Applications, USB Devices, Tamper Attempts, Network',
      'Use the search bar to find specific activities',
      'Filter by device, date range, or category',
      'Click on a device to see its full activity timeline',
      'Export activity data to Excel for records',
    ],
    tips: [
      'USB activity tracking helps identify unauthorized data transfers',
      'Tamper alerts show if students tried to disable the agent or bypass restrictions',
      'Website history shows browsing activity across all monitored devices',
      'Activity updates in real-time via SSE (Server-Sent Events)',
    ],
  },
  {
    id: 'reports',
    title: 'Reports & Analytics',
    icon: <AssessmentIcon />,
    role: 'all',
    tags: ['report', 'analytics', 'export', 'excel', 'pdf', 'chart', 'statistics'],
    steps: [
      'Go to Reports from the sidebar',
      'Choose a report tab: Overview, Devices, User Activity, Errors, Feature Analytics',
      'Use the date range picker to select the period',
      'View charts and statistics for the selected metrics',
      'Click "Export Report" to download in Excel, PDF, CSV, or JSON format',
    ],
    tips: [
      'The Overview dashboard gives you key metrics at a glance',
      'Device reports show individual PC performance over time',
      'Export to Excel for custom analysis in spreadsheet software',
      'Reports help identify problematic devices that need maintenance',
    ],
  },
  {
    id: 'privacy-shield',
    title: 'Privacy Shield',
    icon: <LockIcon />,
    role: 'teacher',
    tags: ['privacy', 'hide', 'projector', 'shield', 'presentation'],
    steps: [
      'Press Ctrl+Shift+H (or click the floating eye button) to activate Privacy Shield',
      'The entire dashboard is hidden behind a branded overlay',
      'Use this when projecting or sharing your screen with the class',
      'If a broadcast is active, the chat panel is available inside the shield',
      'Press Ctrl+Shift+H again or click "Close" to deactivate',
    ],
    tips: [
      'Privacy Shield prevents students from seeing other students\' data on the projected screen',
      'Great for when you need to check the dashboard mid-presentation',
      'Chat messages during broadcast appear inside the privacy shield',
    ],
  },
  {
    id: 'command-palette',
    title: 'Command Palette',
    icon: <KeyboardIcon />,
    role: 'all',
    tags: ['keyboard', 'shortcut', 'command', 'quick', 'search', 'palette'],
    steps: [
      'Press Ctrl+K (or Cmd+K on Mac) to open the Command Palette',
      'Type to search for pages, devices, or commands',
      'Use arrow keys to navigate, Enter to select',
      'Commands include: navigate to pages, send device commands, search devices',
    ],
    tips: [
      'It\'s the fastest way to navigate the app',
      'Type a device name to jump directly to its details',
      'Works from anywhere in the application',
    ],
  },
  {
    id: 'labs',
    title: 'Lab Management',
    icon: <MeetingRoomIcon />,
    role: 'admin',
    tags: ['lab', 'room', 'create', 'manage', 'assign', 'devices'],
    steps: [
      'Navigate to Labs from the sidebar',
      'Click "Create Lab" to add a new lab room',
      'Give it a name and description matching your physical lab',
      'Assign devices to labs by editing the lab and selecting devices',
      'View each lab\'s online/offline device counts at a glance',
    ],
    tips: [
      'Labs help organize devices and make it easy to target specific rooms',
      'Devices can be auto-assigned to labs when the agent is configured with a lab name',
      'All pages (Exam Mode, MCQ Tests, Practicals) support filtering by lab',
    ],
  },
  {
    id: 'roles',
    title: 'User & Role Management',
    icon: <PeopleIcon />,
    role: 'admin',
    tags: ['user', 'role', 'admin', 'teacher', 'assistant', 'account', 'password'],
    steps: [
      'Navigate to Roles from the sidebar (Admin only)',
      'Click "Create User" to add a new account',
      'Set username, password, email, and role',
      'Roles: Super Admin > Admin > Teacher > Lab Assistant',
      'Teachers can use Exam Mode, MCQ Tests, Practicals, and Broadcasting',
      'Admins can also manage Labs, Settings, Security, and Users',
    ],
    tips: [
      'Create separate teacher accounts for each instructor',
      'Lab Assistants have read-only access to the dashboard and activity logs',
      'Enable 2FA for admin accounts from the MFA settings (lock icon near profile)',
      'Change the default admin password immediately after first login!',
    ],
  },
  {
    id: 'settings',
    title: 'System Settings',
    icon: <SettingsIcon />,
    role: 'admin',
    tags: ['settings', 'config', 'security', 'network', 'agent', 'backup'],
    steps: [
      'Navigate to Settings from the sidebar (Admin only)',
      'Configure system-wide settings across multiple categories:',
      '• System — refresh interval, max devices, log retention',
      '• Security — session timeout, password policy, 2FA enforcement, IP whitelist',
      '• Notifications — email alerts, CPU/memory thresholds',
      '• Network — port configuration, CORS, rate limiting',
      '• Agent — report interval, log level for lab PCs',
      '• UI — theme, language, timezone',
    ],
    tips: [
      'Backup your settings regularly using the backup/restore feature',
      'Set CPU/memory thresholds to get alerted about struggling PCs',
      'Enable 2FA enforcement for all admin accounts in production',
    ],
  },
  {
    id: 'bulk-actions',
    title: 'Bulk Device Actions',
    icon: <GroupWorkIcon />,
    role: 'teacher',
    tags: ['bulk', 'mass', 'all', 'group', 'select', 'action'],
    steps: [
      'On the Dashboard, select multiple devices by clicking their checkboxes',
      'Or use "Select All" to select every visible device',
      'The Bulk Actions toolbar appears at the bottom of the screen',
      'Available bulk actions: Lock, Unlock, Shutdown, Restart, Send Message, Take Screenshot, Assign to Group',
    ],
    tips: [
      'Filter by lab first, then Select All to target a specific lab room',
      'Shutdown includes a delay option so students can save their work',
      'Lock/Unlock is instantaneous and great for getting attention',
      'Send Message can be used for announcements across all PCs',
    ],
  },
];

const KEYBOARD_SHORTCUTS = [
  { keys: 'Ctrl + K', action: 'Open Command Palette', mac: 'Cmd + K' },
  { keys: 'Ctrl + Shift + H', action: 'Toggle Privacy Shield', mac: 'Cmd + Shift + H' },
  { keys: 'Ctrl + A', action: 'Select All Devices (on Dashboard)', mac: 'Cmd + A' },
  { keys: 'Escape', action: 'Close any open modal/dialog', mac: 'Escape' },
  { keys: 'F5', action: 'Refresh device data', mac: 'F5' },
];

const FAQ = [
  {
    q: 'A device is not showing up on the dashboard',
    a: `Check the following:
1. Is the LabMonitor Agent running on the student PC? (Check system tray)
2. Is the agent configured with the correct server IP and port?
3. Is the student PC connected to the same network (LAN)?
4. Check the agent log at: C:\\ProgramData\\LabMonitor\\logs\\
5. Try restarting the agent service
6. Verify the firewall allows traffic on port 4000`,
  },
  {
    q: 'Broadcast is laggy or students can\'t connect',
    a: `Broadcasting uses WebRTC (SFU) by default for the best quality:
• The SFU server runs on port 4002 — ensure this port is open on the firewall
• Use a wired LAN connection (not WiFi) for best results
• Ensure the server and all PCs are on the same subnet
• Reduce the number of other network-heavy applications running
• Check the live stats chip (fps/bitrate) in the toolbar to diagnose quality
• If the SFU is unreachable, broadcast falls back to WebSocket/JPEG on port 4000
• If a student can't connect, restart their agent and try again
• For TURN/STUN configuration, see the deployment guide`,
  },
  {
    q: 'Exam mode is not blocking apps properly',
    a: `Verify the following:
• Make sure you added the correct process names (not window titles)
• Use the "Quick Presets" buttons to add common app groups
• Process names are case-insensitive and match partial names
• The agent checks every 2 seconds and kills matching processes
• Some apps have alternative process names (e.g., Chrome = chrome, msedge for Edge)
• Restart the agent if exam mode was activated while the agent was offline`,
  },
  {
    q: 'How do I change the admin password?',
    a: `Go to Settings → Security tab and update your password. Or:
1. Navigate to the Roles page
2. Find your admin account
3. Click Edit and set a new password
**Important:** Change the default admin/admin password immediately in production!`,
  },
  {
    q: 'How do I add the agent to student PCs?',
    a: `Two options:
**Option A — Manual Install:**
1. Copy the LabMonitor Agent installer (.exe) to the student PC
2. Run the installer (requires admin privileges)
3. Configure the server URL in the agent settings: http://<SERVER_IP>:4000

**Option B — Batch Deploy:**
1. On the server, go to C:\\labmonitor\\agent-config\\
2. Edit COMPUTERS.txt with one PC name/IP per line
3. Run deploy-to-pcs.bat as Administrator
4. The agent will be copied and installed on all listed PCs`,
  },
  {
    q: 'Can multiple teachers use the system at the same time?',
    a: `Yes! Create separate accounts for each teacher using the Roles page.
• Each teacher can independently manage devices in their assigned lab
• Only one broadcast can be active at a time (per lab)
• Exam mode can be run by any teacher on their selected devices
• Admin accounts can see and manage everything across all labs`,
  },
  {
    q: 'How do I export student activity or test results?',
    a: `Multiple export options are available:
• **Activity Log** — click the Export button to download activity as Excel
• **MCQ Tests** — click Download Results on any completed test
• **Reports** — go to Reports page and use the Export button (Excel, PDF, CSV, JSON)
• **Screenshots** — right-click a device and Take Screenshot to save`,
  },
  {
    q: 'The agent doesn\'t start automatically on boot',
    a: `The agent uses multiple auto-start mechanisms:
1. **Windows:** Startup registry + Scheduled Task (auto-created during install)
2. **macOS:** LaunchAgent in ~/Library/LaunchAgents/
3. **Linux:** XDG autostart + systemd service

If auto-start isn't working:
• Verify the agent installer completed successfully
• Check Task Scheduler on Windows for "LabMonitor Agent" task
• Reinstall the agent with admin privileges
• On macOS, check: launchctl list | grep labmonitor`,
  },
];

// ─────────────────────────────────────────────────────
// Sub-components
// ─────────────────────────────────────────────────────

function StepList({ steps }) {
  return (
    <List dense disablePadding>
      {steps.map((step, i) => (
        <ListItem key={i} sx={{ pl: 0, py: 0.25, alignItems: 'flex-start' }}>
          <ListItemIcon sx={{ minWidth: 28, mt: 0.5 }}>
            <Chip label={i + 1} size="small" color="primary" sx={{ width: 22, height: 22, fontSize: '0.7rem', '& .MuiChip-label': { px: 0 } }} />
          </ListItemIcon>
          <ListItemText primary={step} primaryTypographyProps={{ fontSize: '0.85rem', lineHeight: 1.5 }} />
        </ListItem>
      ))}
    </List>
  );
}

function TipList({ tips }) {
  return (
    <Box sx={{ mt: 1 }}>
      <Typography variant="subtitle2" color="info.main" sx={{ mb: 0.5, display: 'flex', alignItems: 'center', gap: 0.5 }}>
        <TipsAndUpdatesIcon fontSize="small" /> Pro Tips
      </Typography>
      {tips.map((tip, i) => (
        <Typography key={i} variant="body2" color="text.secondary" sx={{ fontSize: '0.8rem', mb: 0.3, pl: 1 }}>
          • {tip}
        </Typography>
      ))}
    </Box>
  );
}

function RoleBadge({ role }) {
  const colors = { teacher: 'primary', admin: 'secondary', all: 'default' };
  const labels = { teacher: 'Teacher+', admin: 'Admin+', all: 'All Roles' };
  return <Chip label={labels[role] || role} size="small" color={colors[role] || 'default'} variant="outlined" sx={{ fontSize: '0.65rem', height: 20 }} />;
}

// ─────────────────────────────────────────────────────
// Main HelpGuide Component
// ─────────────────────────────────────────────────────

export default function HelpGuide({ open, onClose }) {
  const theme = useTheme();
  const [tab, setTab] = useState(0);
  const [search, setSearch] = useState('');
  const [expandedGuide, setExpandedGuide] = useState(false);

  const filteredGuides = useMemo(() => {
    if (!search.trim()) return FEATURE_GUIDES;
    const q = search.toLowerCase();
    return FEATURE_GUIDES.filter(g =>
      g.title.toLowerCase().includes(q) ||
      g.tags.some(t => t.includes(q)) ||
      g.steps.some(s => s.toLowerCase().includes(q))
    );
  }, [search]);

  const filteredFAQ = useMemo(() => {
    if (!search.trim()) return FAQ;
    const q = search.toLowerCase();
    return FAQ.filter(f =>
      f.q.toLowerCase().includes(q) || f.a.toLowerCase().includes(q)
    );
  }, [search]);

  return (
    <Drawer
      anchor="right"
      open={open}
      onClose={onClose}
      PaperProps={{
        sx: {
          width: { xs: '100%', sm: 520, md: 580 },
          bgcolor: 'background.default',
        },
      }}
    >
      {/* Header */}
      <Box sx={{
        p: 2, pb: 1,
        bgcolor: theme.palette.mode === 'dark' ? alpha(theme.palette.primary.main, 0.08) : alpha(theme.palette.primary.main, 0.04),
        borderBottom: `1px solid ${theme.palette.divider}`,
      }}>
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1.5 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <TipsAndUpdatesIcon color="primary" />
            <Typography variant="h6" fontWeight={700}>Help & Guide</Typography>
          </Box>
          <IconButton onClick={onClose} size="small"><CloseIcon /></IconButton>
        </Box>

        {/* Search */}
        <TextField
          fullWidth
          size="small"
          placeholder="Search help topics..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          slotProps={{
            input: {
              startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment>,
            },
          }}
          sx={{ mb: 1 }}
        />

        {/* Tabs */}
        <Tabs value={tab} onChange={(_, v) => setTab(v)} variant="fullWidth" sx={{ minHeight: 36 }}>
          <Tab label="Get Started" sx={{ minHeight: 36, fontSize: '0.8rem', textTransform: 'none' }} />
          <Tab label="Features" sx={{ minHeight: 36, fontSize: '0.8rem', textTransform: 'none' }} />
          <Tab label="Shortcuts" sx={{ minHeight: 36, fontSize: '0.8rem', textTransform: 'none' }} />
          <Tab label="FAQ" sx={{ minHeight: 36, fontSize: '0.8rem', textTransform: 'none' }} />
        </Tabs>
      </Box>

      {/* Content */}
      <Box sx={{ flex: 1, overflow: 'auto', p: 2 }}>

        {/* Tab 0: Getting Started */}
        {tab === 0 && (
          <Box>
            <Alert severity="info" sx={{ mb: 2, fontSize: '0.8rem' }}>
              Welcome to LabMonitor! Follow these guides to set up your lab and start managing devices.
            </Alert>
            {GETTING_STARTED.map((section, i) => (
              <Paper key={i} variant="outlined" sx={{ p: 2, mb: 2 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1.5 }}>
                  <Box sx={{ color: 'primary.main' }}>{section.icon}</Box>
                  <Typography variant="subtitle1" fontWeight={600}>{section.title}</Typography>
                </Box>
                <Typography variant="body2" sx={{ whiteSpace: 'pre-line', fontSize: '0.85rem', lineHeight: 1.7, color: 'text.secondary' }}>
                  {section.content}
                </Typography>
              </Paper>
            ))}
          </Box>
        )}

        {/* Tab 1: Feature Guides */}
        {tab === 1 && (
          <Box>
            {search && filteredGuides.length === 0 && (
              <Typography color="text.secondary" sx={{ textAlign: 'center', py: 4 }}>
                No matching features found for "{search}"
              </Typography>
            )}
            {filteredGuides.map((guide) => (
              <Accordion
                key={guide.id}
                expanded={expandedGuide === guide.id}
                onChange={(_, isExpanded) => setExpandedGuide(isExpanded ? guide.id : false)}
                sx={{ mb: 1, '&:before': { display: 'none' }, borderRadius: '8px !important', overflow: 'hidden' }}
                variant="outlined"
              >
                <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ py: 0.5 }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flex: 1 }}>
                    <Box sx={{ color: 'primary.main', display: 'flex' }}>{guide.icon}</Box>
                    <Typography variant="subtitle2" sx={{ flex: 1 }}>{guide.title}</Typography>
                    <RoleBadge role={guide.role} />
                  </Box>
                </AccordionSummary>
                <AccordionDetails sx={{ pt: 0 }}>
                  <Typography variant="overline" color="text.secondary" sx={{ fontSize: '0.65rem', letterSpacing: 1 }}>
                    Step-by-step
                  </Typography>
                  <StepList steps={guide.steps} />
                  {guide.tips && <TipList tips={guide.tips} />}
                </AccordionDetails>
              </Accordion>
            ))}
          </Box>
        )}

        {/* Tab 2: Keyboard Shortcuts */}
        {tab === 2 && (
          <Box>
            <Alert severity="info" sx={{ mb: 2, fontSize: '0.8rem' }}>
              Use keyboard shortcuts to navigate faster. On Mac, replace Ctrl with Cmd.
            </Alert>
            <Paper variant="outlined">
              {KEYBOARD_SHORTCUTS.map((shortcut, i) => (
                <React.Fragment key={i}>
                  {i > 0 && <Divider />}
                  <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', px: 2, py: 1.5 }}>
                    <Typography variant="body2" sx={{ fontSize: '0.85rem' }}>{shortcut.action}</Typography>
                    <Box sx={{ display: 'flex', gap: 0.5 }}>
                      <Chip
                        label={shortcut.keys}
                        size="small"
                        variant="outlined"
                        sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}
                      />
                      {shortcut.mac && shortcut.mac !== shortcut.keys && (
                        <Chip
                          label={shortcut.mac}
                          size="small"
                          variant="outlined"
                          color="default"
                          sx={{ fontFamily: 'monospace', fontSize: '0.75rem' }}
                        />
                      )}
                    </Box>
                  </Box>
                </React.Fragment>
              ))}
            </Paper>

            <Typography variant="subtitle2" sx={{ mt: 3, mb: 1.5 }}>Quick Reference</Typography>
            <Paper variant="outlined" sx={{ p: 2 }}>
              <Typography variant="body2" sx={{ fontSize: '0.8rem', lineHeight: 1.8, color: 'text.secondary' }}>
                • <strong>Select devices</strong> — click checkboxes or use "Select All"{'\n'}
                • <strong>Filter by lab</strong> — use the lab dropdown in the toolbar{'\n'}
                • <strong>Right-click device</strong> — opens context menu with quick actions{'\n'}
                • <strong>Double-click device</strong> — opens full device details{'\n'}
                • <strong>Drag-select</strong> — click and drag on Dashboard to select multiple{'\n'}
              </Typography>
            </Paper>
          </Box>
        )}

        {/* Tab 3: FAQ */}
        {tab === 3 && (
          <Box>
            {search && filteredFAQ.length === 0 && (
              <Typography color="text.secondary" sx={{ textAlign: 'center', py: 4 }}>
                No matching FAQ for "{search}"
              </Typography>
            )}
            {filteredFAQ.map((faq, i) => (
              <Accordion key={i} sx={{ mb: 1, '&:before': { display: 'none' }, borderRadius: '8px !important', overflow: 'hidden' }} variant="outlined">
                <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ py: 0.5 }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <InfoOutlinedIcon fontSize="small" color="primary" />
                    <Typography variant="subtitle2" sx={{ fontSize: '0.85rem' }}>{faq.q}</Typography>
                  </Box>
                </AccordionSummary>
                <AccordionDetails>
                  <Typography variant="body2" sx={{ whiteSpace: 'pre-line', fontSize: '0.83rem', lineHeight: 1.7, color: 'text.secondary' }}>
                    {faq.a}
                  </Typography>
                </AccordionDetails>
              </Accordion>
            ))}
          </Box>
        )}
      </Box>

      {/* Footer */}
      <Box sx={{
        p: 1.5,
        borderTop: `1px solid ${theme.palette.divider}`,
        bgcolor: theme.palette.mode === 'dark' ? 'rgba(255,255,255,0.02)' : 'grey.50',
        textAlign: 'center',
      }}>
        <Typography variant="caption" color="text.secondary">
          LabMonitor v1.1.0 — Press Ctrl+K for Command Palette
        </Typography>
      </Box>
    </Drawer>
  );
}
