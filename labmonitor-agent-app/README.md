# LabMonitor Agent - Electron App

A comprehensive, cross-platform Electron application for LabMonitor device management. This agent provides real-time monitoring, remote control, and seamless integration with the LabMonitor backend system.

## 🚀 Features

### Core Functionality
- **Real-time System Monitoring**: CPU, memory, disk usage, and process tracking
- **Remote Command Execution**: Execute commands remotely from the backend
- **Screen Viewing & Broadcasting**: Real-time screen sharing with WebRTC support
- **Input Blocking**: Secure input blocking during broadcasts and exam modes
- **Service Integration**: Install as a system service for automatic startup

### Cross-Platform Support
- **Windows**: NSIS installer, portable executable, Windows service
- **macOS**: DMG installer, LaunchAgent integration
- **Linux**: AppImage, DEB/RPM packages, systemd service

### Advanced Features
- **Auto-Updates**: Automatic update checking and installation
- **Python Agent Integration**: Seamless integration with Python monitoring agent
- **Comprehensive Logging**: Detailed logging with log viewer
- **System Tray**: Background operation with system tray integration
- **Security**: Secure IPC communication and input validation

## 📦 Installation

### Prerequisites
- Node.js 16+ 
- npm or yarn
- Python 3.7+ (for Python agent integration)
- Platform-specific build tools

### Development Setup
```bash
# Clone the repository
git clone <repository-url>
cd labmonitor-agent-app

# Install dependencies
npm install

# Start development server
npm start
```

### Building for Production
```bash
# Build for current platform
npm run build

# Build for specific platforms
npm run build:win    # Windows
npm run build:mac    # macOS
npm run build:linux  # Linux

# Build for all platforms
./build-all.sh --all
```

## 🔧 Configuration

### Backend Connection
The agent connects to a LabMonitor backend server. Configure the connection through:
1. **UI Settings**: Use the built-in settings panel
2. **Environment Variables**: Set `LABMONITOR_BACKEND_URL`
3. **Config File**: Edit `agent_config.json`

### Service Installation
Install as a system service for automatic startup:

#### Windows
```cmd
# Run as Administrator
install_windows_service.bat
```

#### macOS
```bash
./install_macos_service.sh
```

#### Linux
```bash
sudo ./install_linux_service.sh
```

## 🎯 Usage

### Main Interface
- **Dashboard**: Real-time system status and metrics
- **Settings**: Backend configuration and service management
- **Python Agent Control**: Start/stop the integrated Python agent
- **Log Viewer**: View and manage application logs

### System Tray
Right-click the system tray icon for:
- Show/Hide main window
- Service management
- Update checking
- Log access
- Restart/Quit options

### Remote Control
The agent responds to commands from the LabMonitor backend:
- `START_BROADCAST`: Start screen broadcasting
- `STOP_BROADCAST`: Stop screen broadcasting
- `block_input`: Block user input
- `unblock_input`: Restore user input
- `restart`: Restart the agent

## 🏗️ Architecture

### Main Process (`main.js`)
- Application lifecycle management
- System service integration
- Python agent process management
- Auto-updater configuration
- IPC handlers for renderer communication

### Renderer Process (`renderer/`)
- **index.html**: Main dashboard interface
- **main.js**: UI logic and API communication
- **broadcast.html**: Fullscreen broadcast viewer
- **broadcast.js**: WebRTC broadcast handling

### Preload Script (`preload.js`)
- Secure API exposure to renderer
- IPC communication bridge
- Security context isolation

## 🔒 Security

### Input Blocking
- Cross-platform input blocking during broadcasts
- Emergency exit (ESC x3) for user safety
- Process-level input interception

### Communication Security
- Context isolation between main and renderer processes
- Secure IPC with input validation
- HTTPS support for backend communication

### Service Security
- Minimal privilege service installation
- Secure file permissions
- Process isolation

## 📊 Monitoring

### System Metrics
- CPU usage percentage
- Memory usage and available
- Disk usage and I/O statistics
- Network activity monitoring
- Process list and resource usage

### Logging
- Structured logging with timestamps
- Log rotation and management
- Error tracking and reporting
- Performance metrics

## 🚀 Deployment

### Development
```bash
npm start
```

### Production Build
```bash
npm run build
```

### Distribution
Built applications are available in the `dist/` directory:
- **Windows**: `dist/win-unpacked/` or installer `.exe`
- **macOS**: `dist/mac/` or `.dmg` installer
- **Linux**: `dist/linux-unpacked/` or `.AppImage`

### Auto-Updates
Configure auto-updates in `package.json`:
```json
{
  "build": {
    "publish": {
      "provider": "github",
      "owner": "your-org",
      "repo": "labmonitor-agent"
    }
  }
}
```

## 🐛 Troubleshooting

### Common Issues

#### Service Won't Start
- Check file permissions
- Verify executable path
- Review system logs

#### Backend Connection Failed
- Verify backend URL
- Check network connectivity
- Review firewall settings

#### Python Agent Issues
- Ensure Python 3.7+ is installed
- Check Python agent file exists
- Review Python dependencies

### Logs
- **Windows**: `%APPDATA%/LabMonitor Agent/logs/`
- **macOS**: `~/Library/Logs/LabMonitor/`
- **Linux**: `/var/log/labmonitor/`

### Debug Mode
```bash
# Enable debug logging
DEBUG=* npm start

# Verbose output
npm start -- --verbose
```

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests if applicable
5. Submit a pull request

## 📄 License

MIT License - see LICENSE file for details

## 🆘 Support

- **Documentation**: [Wiki](https://github.com/labmonitor/labmonitor-agent/wiki)
- **Issues**: [GitHub Issues](https://github.com/labmonitor/labmonitor-agent/issues)
- **Discussions**: [GitHub Discussions](https://github.com/labmonitor/labmonitor-agent/discussions)

## 🔄 Version History

### v1.0.0
- Initial release
- Cross-platform support
- Basic monitoring and control
- Service integration
- Auto-updater support

---

**LabMonitor Agent** - Professional device management made simple.