/**
 * Mass Deployment Generator
 * Generates deployment packages (MSI/PKG/DEB) with organization-specific configuration
 * Supports GPO, SCCM, Intune, and Jamf deployment methods
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execSync } = require('child_process');

class DeploymentGenerator {
  constructor() {
    this.outputDir = path.join(__dirname, '..', 'deployment-packages');
    this.templatesDir = path.join(__dirname, '..', 'deployment-templates');
  }

  /**
   * Generate complete deployment package for an organization
   */
  async generateDeploymentPackage(config) {
    const {
      organizationId,
      organizationName,
      serverUrl,
      orgToken,
      platform = 'all', // 'windows', 'macos', 'linux', 'all'
      deploymentMethod = 'manual', // 'gpo', 'sccm', 'intune', 'jamf', 'manual'
      silentInstall = true,
      autoStart = true,
      installPath = null,
      agentVersion = '1.0.0'
    } = config;

    console.log(`[DeploymentGenerator] Generating package for ${organizationName}...`);

    // Create organization token if not provided
    const token = orgToken || this.generateOrgToken(organizationId);

    // Create output directory
    const packageDir = path.join(this.outputDir, organizationId);
    if (!fs.existsSync(packageDir)) {
      fs.mkdirSync(packageDir, { recursive: true });
    }

    // Generate configuration file
    const agentConfig = this.generateAgentConfig({
      organizationId,
      organizationName,
      serverUrl,
      token,
      autoStart
    });

    fs.writeFileSync(
      path.join(packageDir, 'agent-config.json'),
      JSON.stringify(agentConfig, null, 2)
    );

    const result = {
      organizationId,
      packageDir,
      platforms: [],
      deploymentScripts: [],
      configFile: path.join(packageDir, 'agent-config.json')
    };

    // Generate platform-specific packages
    if (platform === 'all' || platform === 'windows') {
      const windowsResult = await this.generateWindowsPackage({
        packageDir,
        config: agentConfig,
        silentInstall,
        installPath: installPath || 'C:\\Program Files\\LabMonitor',
        deploymentMethod,
        agentVersion
      });
      result.platforms.push(windowsResult);
    }

    if (platform === 'all' || platform === 'macos') {
      const macResult = await this.generateMacOSPackage({
        packageDir,
        config: agentConfig,
        installPath: installPath || '/Applications/LabMonitor.app',
        agentVersion
      });
      result.platforms.push(macResult);
    }

    if (platform === 'all' || platform === 'linux') {
      const linuxResult = await this.generateLinuxPackage({
        packageDir,
        config: agentConfig,
        installPath: installPath || '/opt/labmonitor',
        agentVersion
      });
      result.platforms.push(linuxResult);
    }

    // Generate deployment scripts based on method
    switch (deploymentMethod) {
      case 'gpo':
        result.deploymentScripts.push(this.generateGPOScript(packageDir, agentConfig));
        break;
      case 'sccm':
        result.deploymentScripts.push(this.generateSCCMScript(packageDir, agentConfig));
        break;
      case 'intune':
        result.deploymentScripts.push(this.generateIntunePackage(packageDir, agentConfig));
        break;
      case 'jamf':
        result.deploymentScripts.push(this.generateJamfScript(packageDir, agentConfig));
        break;
      default:
        result.deploymentScripts.push(this.generateManualScript(packageDir, agentConfig));
    }

    // Generate README
    this.generateReadme(packageDir, config, result);

    console.log(`[DeploymentGenerator] Package generated at: ${packageDir}`);
    return result;
  }

  /**
   * Generate organization token
   */
  generateOrgToken(organizationId) {
    const timestamp = Date.now().toString();
    const data = `${organizationId}:${timestamp}`;
    const signature = crypto
      .createHmac('sha256', process.env.ORG_TOKEN_SECRET || 'labmonitor-secret')
      .update(data)
      .digest('hex');
    
    return Buffer.from(`${data}:${signature}`).toString('base64');
  }

  /**
   * Generate agent configuration
   */
  generateAgentConfig({ organizationId, organizationName, serverUrl, token, autoStart }) {
    return {
      organization: {
        id: organizationId,
        name: organizationName,
        token: token
      },
      server: {
        url: serverUrl,
        wsUrl: serverUrl.replace(/^http/, 'ws'),
        reconnectInterval: 5000,
        maxReconnectAttempts: -1 // Infinite
      },
      agent: {
        autoStart: autoStart,
        startWithSystem: true,
        minimizeToTray: true,
        preventUninstall: true,
        preventTaskKill: true
      },
      features: {
        screenCapture: true,
        processMonitoring: true,
        networkMonitoring: true,
        peripheralMonitoring: true,
        remoteTerminal: true,
        fileDistribution: true,
        examMode: true
      },
      security: {
        encryptCommunication: true,
        validateServerCert: true,
        antiTamper: true
      },
      logging: {
        level: 'info',
        maxFiles: 5,
        maxSizeMb: 10
      }
    };
  }

  /**
   * Generate Windows MSI package files
   */
  async generateWindowsPackage({ packageDir, config, silentInstall, installPath, deploymentMethod, agentVersion }) {
    const windowsDir = path.join(packageDir, 'windows');
    if (!fs.existsSync(windowsDir)) {
      fs.mkdirSync(windowsDir, { recursive: true });
    }

    // Generate WiX installer XML
    const wxsContent = this.generateWixXml({
      config,
      installPath,
      agentVersion
    });
    fs.writeFileSync(path.join(windowsDir, 'LabMonitorAgent.wxs'), wxsContent);

    // Generate silent install batch script
    const silentScript = `@echo off
REM LabMonitor Agent Silent Installer
REM Organization: ${config.organization.name}
REM Generated: ${new Date().toISOString()}

echo Installing LabMonitor Agent...

REM Check for admin privileges
net session >nul 2>&1
if %errorLevel% neq 0 (
    echo Error: Administrator privileges required.
    exit /b 1
)

REM Install MSI silently
msiexec /i "%~dp0LabMonitorAgent.msi" /qn /norestart ORGANIZATION_ID="${config.organization.id}" ORGANIZATION_TOKEN="${config.organization.token}" SERVER_URL="${config.server.url}" INSTALL_PATH="${installPath}"

REM Verify installation
if exist "${installPath}\\LabMonitorAgent.exe" (
    echo Installation successful.
    
    REM Copy configuration
    copy /y "%~dp0agent-config.json" "${installPath}\\config\\agent-config.json"
    
    REM Start service
    net start LabMonitorAgent
    
    echo LabMonitor Agent is now running.
) else (
    echo Installation failed.
    exit /b 1
)

exit /b 0
`;
    fs.writeFileSync(path.join(windowsDir, 'install-silent.bat'), silentScript);

    // Generate unattended install script for GPO/SCCM
    const unattendedScript = `@echo off
REM LabMonitor Agent Unattended Installer for GPO/SCCM
setlocal enabledelayedexpansion

set "INSTALLER_PATH=%~dp0LabMonitorAgent.msi"
set "LOG_FILE=%TEMP%\\LabMonitorInstall.log"

REM Run MSI with full logging
msiexec /i "%INSTALLER_PATH%" /qn /norestart /l*v "%LOG_FILE%" ^
    ORGANIZATION_ID="${config.organization.id}" ^
    ORGANIZATION_TOKEN="${config.organization.token}" ^
    SERVER_URL="${config.server.url}" ^
    INSTALL_PATH="${installPath}" ^
    REINSTALLMODE=vomus ^
    REINSTALL=ALL

set "EXIT_CODE=%ERRORLEVEL%"

REM Log result
if %EXIT_CODE% equ 0 (
    echo %DATE% %TIME% - Installation successful >> "%LOG_FILE%"
) else if %EXIT_CODE% equ 3010 (
    echo %DATE% %TIME% - Installation successful, reboot required >> "%LOG_FILE%"
) else (
    echo %DATE% %TIME% - Installation failed with code %EXIT_CODE% >> "%LOG_FILE%"
)

exit /b %EXIT_CODE%
`;
    fs.writeFileSync(path.join(windowsDir, 'install-unattended.bat'), unattendedScript);

    // Generate PowerShell installer
    const psScript = this.generatePowerShellInstaller(config, installPath);
    fs.writeFileSync(path.join(windowsDir, 'Install-LabMonitor.ps1'), psScript);

    // Generate uninstall script
    const uninstallScript = `@echo off
REM LabMonitor Agent Uninstaller
echo Uninstalling LabMonitor Agent...

REM Stop service
net stop LabMonitorAgent >nul 2>&1

REM Get product code and uninstall
for /f "tokens=2*" %%a in ('reg query "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall" /s /f "LabMonitor" 2^>nul ^| findstr "UninstallString"') do (
    echo Running: %%b
    %%b /qn /norestart
)

echo Uninstallation complete.
`;
    fs.writeFileSync(path.join(windowsDir, 'uninstall.bat'), uninstallScript);

    // Copy config file
    fs.copyFileSync(
      path.join(packageDir, 'agent-config.json'),
      path.join(windowsDir, 'agent-config.json')
    );

    return {
      platform: 'windows',
      directory: windowsDir,
      files: ['LabMonitorAgent.wxs', 'install-silent.bat', 'install-unattended.bat', 'Install-LabMonitor.ps1', 'uninstall.bat', 'agent-config.json'],
      buildInstructions: 'Run: candle LabMonitorAgent.wxs && light LabMonitorAgent.wixobj -o LabMonitorAgent.msi'
    };
  }

  /**
   * Generate WiX XML for MSI
   */
  generateWixXml({ config, installPath, agentVersion }) {
    const productGuid = this.generateGuid();
    const upgradeGuid = this.generateGuid();

    return `<?xml version="1.0" encoding="UTF-8"?>
<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi">
  <Product Id="${productGuid}" 
           Name="LabMonitor Agent" 
           Language="1033" 
           Version="${agentVersion}" 
           Manufacturer="LabMonitor" 
           UpgradeCode="${upgradeGuid}">
    
    <Package InstallerVersion="200" 
             Compressed="yes" 
             InstallScope="perMachine"
             Description="LabMonitor Agent for ${config.organization.name}"
             Comments="Silent network monitoring and management agent" />

    <MajorUpgrade DowngradeErrorMessage="A newer version of LabMonitor Agent is already installed." />
    <MediaTemplate EmbedCab="yes" />

    <Property Id="ORGANIZATION_ID" Value="${config.organization.id}" />
    <Property Id="ORGANIZATION_TOKEN" Secure="yes" />
    <Property Id="SERVER_URL" Value="${config.server.url}" />
    <Property Id="INSTALL_PATH" Value="${installPath}" />

    <Feature Id="MainFeature" Title="LabMonitor Agent" Level="1">
      <ComponentGroupRef Id="ProductComponents" />
      <ComponentRef Id="RegistryEntries" />
      <ComponentRef Id="ServiceInstaller" />
    </Feature>

    <Directory Id="TARGETDIR" Name="SourceDir">
      <Directory Id="ProgramFilesFolder">
        <Directory Id="INSTALLFOLDER" Name="LabMonitor">
          <Directory Id="ConfigFolder" Name="config" />
          <Directory Id="LogsFolder" Name="logs" />
        </Directory>
      </Directory>
    </Directory>

    <ComponentGroup Id="ProductComponents" Directory="INSTALLFOLDER">
      <Component Id="MainExecutable" Guid="${this.generateGuid()}">
        <File Id="AgentExe" Source="$(var.SourceDir)\\LabMonitorAgent.exe" KeyPath="yes" />
      </Component>
      <Component Id="ConfigFile" Guid="${this.generateGuid()}" Directory="ConfigFolder">
        <File Id="AgentConfig" Source="$(var.SourceDir)\\agent-config.json" KeyPath="yes" />
      </Component>
    </ComponentGroup>

    <Component Id="RegistryEntries" Directory="INSTALLFOLDER" Guid="${this.generateGuid()}">
      <RegistryKey Root="HKLM" Key="SOFTWARE\\LabMonitor">
        <RegistryValue Type="string" Name="OrganizationId" Value="[ORGANIZATION_ID]" />
        <RegistryValue Type="string" Name="ServerUrl" Value="[SERVER_URL]" />
        <RegistryValue Type="string" Name="InstallPath" Value="[INSTALLFOLDER]" />
        <RegistryValue Type="string" Name="Version" Value="${agentVersion}" />
      </RegistryKey>
      <RegistryKey Root="HKLM" Key="SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run">
        <RegistryValue Type="string" Name="LabMonitor" Value="[INSTALLFOLDER]LabMonitorAgent.exe --minimized" />
      </RegistryKey>
    </Component>

    <Component Id="ServiceInstaller" Directory="INSTALLFOLDER" Guid="${this.generateGuid()}">
      <File Id="ServiceExe" Source="$(var.SourceDir)\\LabMonitorService.exe" KeyPath="yes" />
      <ServiceInstall Id="ServiceInstaller"
                      Type="ownProcess"
                      Vital="yes"
                      Name="LabMonitorAgent"
                      DisplayName="LabMonitor Agent Service"
                      Description="LabMonitor network monitoring and management agent"
                      Start="auto"
                      Account="LocalSystem"
                      ErrorControl="normal"
                      Interactive="no">
        <ServiceConfig DelayedAutoStart="no" OnInstall="yes" OnReinstall="yes" />
      </ServiceInstall>
      <ServiceControl Id="StartService" Start="install" Stop="both" Remove="uninstall" Name="LabMonitorAgent" Wait="yes" />
    </Component>

    <!-- Custom actions for configuration -->
    <CustomAction Id="WriteConfig" Directory="INSTALLFOLDER" Execute="deferred" Impersonate="no"
                  ExeCommand='cmd.exe /c echo Writing configuration...' />

    <InstallExecuteSequence>
      <Custom Action="WriteConfig" Before="InstallFinalize">NOT Installed</Custom>
    </InstallExecuteSequence>

  </Product>
</Wix>`;
  }

  /**
   * Generate PowerShell installer script
   */
  generatePowerShellInstaller(config, installPath) {
    return `#Requires -RunAsAdministrator
<#
.SYNOPSIS
    LabMonitor Agent Installer for ${config.organization.name}
.DESCRIPTION
    Installs and configures the LabMonitor Agent silently
.PARAMETER InstallPath
    Installation directory (default: ${installPath})
.PARAMETER NoStart
    Don't start the service after installation
#>

param(
    [string]$InstallPath = "${installPath}",
    [switch]$NoStart
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

# Configuration
$OrgId = "${config.organization.id}"
$OrgToken = "${config.organization.token}"
$ServerUrl = "${config.server.url}"
$ServiceName = "LabMonitorAgent"

Write-Host "====================================" -ForegroundColor Cyan
Write-Host "  LabMonitor Agent Installer" -ForegroundColor Cyan
Write-Host "  Organization: ${config.organization.name}" -ForegroundColor Cyan
Write-Host "====================================" -ForegroundColor Cyan

# Check for existing installation
$existingService = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existingService) {
    Write-Host "Stopping existing service..." -ForegroundColor Yellow
    Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
}

# Create installation directory
if (!(Test-Path $InstallPath)) {
    Write-Host "Creating installation directory..."
    New-Item -ItemType Directory -Path $InstallPath -Force | Out-Null
    New-Item -ItemType Directory -Path "$InstallPath\\config" -Force | Out-Null
    New-Item -ItemType Directory -Path "$InstallPath\\logs" -Force | Out-Null
}

# Copy files
Write-Host "Installing files..."
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Copy-Item "$ScriptDir\\*" -Destination $InstallPath -Recurse -Force -Exclude "*.ps1"

# Write configuration
Write-Host "Writing configuration..."
$config = @{
    organization = @{
        id = $OrgId
        name = "${config.organization.name}"
        token = $OrgToken
    }
    server = @{
        url = $ServerUrl
        wsUrl = $ServerUrl -replace "^http", "ws"
    }
    agent = @{
        autoStart = $true
        startWithSystem = $true
    }
}

$config | ConvertTo-Json -Depth 10 | Out-File "$InstallPath\\config\\agent-config.json" -Encoding UTF8

# Register service
Write-Host "Registering service..."
$servicePath = "$InstallPath\\LabMonitorAgent.exe"

if (!(Get-Service -Name $ServiceName -ErrorAction SilentlyContinue)) {
    New-Service -Name $ServiceName \`
                -BinaryPathName $servicePath \`
                -DisplayName "LabMonitor Agent" \`
                -Description "LabMonitor network monitoring and management agent" \`
                -StartupType Automatic | Out-Null
}

# Set service recovery options
Write-Host "Configuring service recovery..."
sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/5000/restart/5000

# Add to startup
Write-Host "Adding to system startup..."
Set-ItemProperty -Path "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run" \`
                 -Name "LabMonitor" \`
                 -Value "$servicePath --minimized"

# Add firewall rules
Write-Host "Configuring firewall..."
$firewallRule = Get-NetFirewallRule -DisplayName "LabMonitor Agent" -ErrorAction SilentlyContinue
if (!$firewallRule) {
    New-NetFirewallRule -DisplayName "LabMonitor Agent" \`
                        -Direction Outbound \`
                        -Program $servicePath \`
                        -Action Allow \`
                        -Profile Any | Out-Null
}

# Start service
if (!$NoStart) {
    Write-Host "Starting service..."
    Start-Service -Name $ServiceName
    Start-Sleep -Seconds 3
    
    $service = Get-Service -Name $ServiceName
    if ($service.Status -eq "Running") {
        Write-Host "Service started successfully!" -ForegroundColor Green
    } else {
        Write-Host "Warning: Service may not have started correctly" -ForegroundColor Yellow
    }
}

Write-Host ""
Write-Host "====================================" -ForegroundColor Green
Write-Host "  Installation Complete!" -ForegroundColor Green
Write-Host "  Install Path: $InstallPath" -ForegroundColor Green
Write-Host "====================================" -ForegroundColor Green
`;
  }

  /**
   * Generate macOS PKG package files
   */
  async generateMacOSPackage({ packageDir, config, installPath, agentVersion }) {
    const macDir = path.join(packageDir, 'macos');
    if (!fs.existsSync(macDir)) {
      fs.mkdirSync(macDir, { recursive: true });
    }

    // Generate postinstall script
    const postinstall = `#!/bin/bash
# LabMonitor Agent Post-Install Script
# Organization: ${config.organization.name}

INSTALL_PATH="${installPath}"
CONFIG_DIR="/Library/Application Support/LabMonitor"
LAUNCH_DAEMON="/Library/LaunchDaemons/com.labmonitor.agent.plist"

# Create config directory
mkdir -p "$CONFIG_DIR"
chmod 755 "$CONFIG_DIR"

# Write configuration
cat > "$CONFIG_DIR/agent-config.json" << 'EOF'
${JSON.stringify(config, null, 2)}
EOF

chmod 644 "$CONFIG_DIR/agent-config.json"

# Create LaunchDaemon plist
cat > "$LAUNCH_DAEMON" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.labmonitor.agent</string>
    <key>ProgramArguments</key>
    <array>
        <string>$INSTALL_PATH/Contents/MacOS/LabMonitor</string>
        <string>--daemon</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <dict>
        <key>SuccessfulExit</key>
        <false/>
    </dict>
    <key>StandardOutPath</key>
    <string>/var/log/labmonitor/agent.log</string>
    <key>StandardErrorPath</key>
    <string>/var/log/labmonitor/agent-error.log</string>
    <key>ThrottleInterval</key>
    <integer>10</integer>
</dict>
</plist>
EOF

chmod 644 "$LAUNCH_DAEMON"

# Create log directory
mkdir -p /var/log/labmonitor
chmod 755 /var/log/labmonitor

# Load the LaunchDaemon
launchctl load "$LAUNCH_DAEMON"

exit 0
`;
    fs.writeFileSync(path.join(macDir, 'postinstall'), postinstall);
    fs.chmodSync(path.join(macDir, 'postinstall'), '755');

    // Generate preinstall script
    const preinstall = `#!/bin/bash
# LabMonitor Agent Pre-Install Script

LAUNCH_DAEMON="/Library/LaunchDaemons/com.labmonitor.agent.plist"

# Stop existing service if running
if [ -f "$LAUNCH_DAEMON" ]; then
    launchctl unload "$LAUNCH_DAEMON" 2>/dev/null || true
fi

# Kill any running instances
pkill -f "LabMonitor" 2>/dev/null || true

exit 0
`;
    fs.writeFileSync(path.join(macDir, 'preinstall'), preinstall);
    fs.chmodSync(path.join(macDir, 'preinstall'), '755');

    // Generate build script
    const buildScript = `#!/bin/bash
# Build PKG for LabMonitor Agent
# Usage: ./build-pkg.sh <version>

VERSION=\${1:-"${agentVersion}"}
IDENTIFIER="com.labmonitor.agent"
OUTPUT="LabMonitorAgent-\${VERSION}.pkg"

# Build component package
pkgbuild --root ./payload \\
         --scripts ./scripts \\
         --identifier "$IDENTIFIER" \\
         --version "$VERSION" \\
         --install-location "${installPath}" \\
         component.pkg

# Build product archive with distribution
productbuild --package component.pkg \\
             --identifier "$IDENTIFIER" \\
             --version "$VERSION" \\
             "$OUTPUT"

# Clean up
rm -f component.pkg

echo "Package created: $OUTPUT"
`;
    fs.writeFileSync(path.join(macDir, 'build-pkg.sh'), buildScript);
    fs.chmodSync(path.join(macDir, 'build-pkg.sh'), '755');

    // Generate MDM configuration profile
    const mobileconfig = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>PayloadContent</key>
    <array>
        <dict>
            <key>PayloadDescription</key>
            <string>LabMonitor Agent Configuration</string>
            <key>PayloadDisplayName</key>
            <string>LabMonitor</string>
            <key>PayloadIdentifier</key>
            <string>com.labmonitor.agent.config</string>
            <key>PayloadType</key>
            <string>com.apple.ManagedClient.preferences</string>
            <key>PayloadUUID</key>
            <string>${this.generateGuid()}</string>
            <key>PayloadVersion</key>
            <integer>1</integer>
            <key>PayloadContent</key>
            <dict>
                <key>com.labmonitor.agent</key>
                <dict>
                    <key>Forced</key>
                    <array>
                        <dict>
                            <key>mcx_preference_settings</key>
                            <dict>
                                <key>OrganizationId</key>
                                <string>${config.organization.id}</string>
                                <key>ServerUrl</key>
                                <string>${config.server.url}</string>
                            </dict>
                        </dict>
                    </array>
                </dict>
            </dict>
        </dict>
    </array>
    <key>PayloadDescription</key>
    <string>LabMonitor Agent for ${config.organization.name}</string>
    <key>PayloadDisplayName</key>
    <string>LabMonitor Agent</string>
    <key>PayloadIdentifier</key>
    <string>com.labmonitor.agent.profile</string>
    <key>PayloadOrganization</key>
    <string>${config.organization.name}</string>
    <key>PayloadType</key>
    <string>Configuration</string>
    <key>PayloadUUID</key>
    <string>${this.generateGuid()}</string>
    <key>PayloadVersion</key>
    <integer>1</integer>
</dict>
</plist>
`;
    fs.writeFileSync(path.join(macDir, 'LabMonitor.mobileconfig'), mobileconfig);

    // Copy config file
    fs.copyFileSync(
      path.join(packageDir, 'agent-config.json'),
      path.join(macDir, 'agent-config.json')
    );

    return {
      platform: 'macos',
      directory: macDir,
      files: ['postinstall', 'preinstall', 'build-pkg.sh', 'LabMonitor.mobileconfig', 'agent-config.json'],
      buildInstructions: 'Run: ./build-pkg.sh 1.0.0'
    };
  }

  /**
   * Generate Linux DEB/RPM package files
   */
  async generateLinuxPackage({ packageDir, config, installPath, agentVersion }) {
    const linuxDir = path.join(packageDir, 'linux');
    if (!fs.existsSync(linuxDir)) {
      fs.mkdirSync(linuxDir, { recursive: true });
    }

    // Generate systemd service file
    const systemdService = `[Unit]
Description=LabMonitor Agent
Documentation=https://docs.labmonitor.io
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
WorkingDirectory=${installPath}
ExecStart=${installPath}/labmonitor-agent --daemon
ExecReload=/bin/kill -HUP $MAINPID
Restart=always
RestartSec=5
LimitNOFILE=65536
Environment=NODE_ENV=production

# Security hardening
NoNewPrivileges=false
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=${installPath}/logs /var/log/labmonitor

[Install]
WantedBy=multi-user.target
`;
    fs.writeFileSync(path.join(linuxDir, 'labmonitor-agent.service'), systemdService);

    // Generate Debian control file
    const debianControl = `Package: labmonitor-agent
Version: ${agentVersion}
Section: admin
Priority: optional
Architecture: amd64
Maintainer: LabMonitor <support@labmonitor.io>
Description: LabMonitor Agent for ${config.organization.name}
 Network monitoring and management agent for educational
 and enterprise lab environments.
Depends: libc6 (>= 2.17)
Homepage: https://labmonitor.io
`;
    fs.writeFileSync(path.join(linuxDir, 'control'), debianControl);

    // Generate postinst script
    const postinst = `#!/bin/bash
# LabMonitor Agent Post-Install Script

set -e

INSTALL_PATH="${installPath}"
CONFIG_DIR="/etc/labmonitor"
LOG_DIR="/var/log/labmonitor"

# Create directories
mkdir -p "$CONFIG_DIR"
mkdir -p "$LOG_DIR"

# Write configuration
cat > "$CONFIG_DIR/agent-config.json" << 'EOF'
${JSON.stringify(config, null, 2)}
EOF

chmod 600 "$CONFIG_DIR/agent-config.json"

# Install systemd service
cp "$INSTALL_PATH/labmonitor-agent.service" /etc/systemd/system/
systemctl daemon-reload

# Enable and start service
systemctl enable labmonitor-agent
systemctl start labmonitor-agent

echo "LabMonitor Agent installed and started successfully."
`;
    fs.writeFileSync(path.join(linuxDir, 'postinst'), postinst);
    fs.chmodSync(path.join(linuxDir, 'postinst'), '755');

    // Generate prerm script
    const prerm = `#!/bin/bash
# LabMonitor Agent Pre-Remove Script

set -e

# Stop and disable service
systemctl stop labmonitor-agent 2>/dev/null || true
systemctl disable labmonitor-agent 2>/dev/null || true

exit 0
`;
    fs.writeFileSync(path.join(linuxDir, 'prerm'), prerm);
    fs.chmodSync(path.join(linuxDir, 'prerm'), '755');

    // Generate install script
    const installScript = `#!/bin/bash
# LabMonitor Agent Installer for Linux
# Organization: ${config.organization.name}

set -e

INSTALL_PATH="${installPath}"
CONFIG_DIR="/etc/labmonitor"
LOG_DIR="/var/log/labmonitor"
SERVICE_FILE="/etc/systemd/system/labmonitor-agent.service"

echo "====================================="
echo "  LabMonitor Agent Installer"
echo "  Organization: ${config.organization.name}"
echo "====================================="

# Check root
if [ "$EUID" -ne 0 ]; then
    echo "Error: Please run as root"
    exit 1
fi

# Detect distribution
if [ -f /etc/debian_version ]; then
    PKG_MANAGER="apt"
elif [ -f /etc/redhat-release ]; then
    PKG_MANAGER="yum"
else
    echo "Warning: Unknown distribution, proceeding anyway..."
fi

# Stop existing installation
if systemctl is-active --quiet labmonitor-agent; then
    echo "Stopping existing service..."
    systemctl stop labmonitor-agent
fi

# Create directories
echo "Creating directories..."
mkdir -p "$INSTALL_PATH"
mkdir -p "$CONFIG_DIR"
mkdir -p "$LOG_DIR"

# Copy files
echo "Installing files..."
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cp -r "$SCRIPT_DIR"/* "$INSTALL_PATH/"
chmod +x "$INSTALL_PATH/labmonitor-agent"

# Write configuration
echo "Writing configuration..."
cat > "$CONFIG_DIR/agent-config.json" << 'EOF'
${JSON.stringify(config, null, 2)}
EOF
chmod 600 "$CONFIG_DIR/agent-config.json"

# Install systemd service
echo "Installing systemd service..."
cp "$INSTALL_PATH/labmonitor-agent.service" "$SERVICE_FILE"
systemctl daemon-reload

# Enable and start
echo "Starting service..."
systemctl enable labmonitor-agent
systemctl start labmonitor-agent

# Verify
sleep 2
if systemctl is-active --quiet labmonitor-agent; then
    echo ""
    echo "====================================="
    echo "  Installation Complete!"
    echo "  Service Status: Running"
    echo "====================================="
else
    echo ""
    echo "Warning: Service may not have started correctly."
    echo "Check logs: journalctl -u labmonitor-agent"
fi
`;
    fs.writeFileSync(path.join(linuxDir, 'install.sh'), installScript);
    fs.chmodSync(path.join(linuxDir, 'install.sh'), '755');

    // Copy config file
    fs.copyFileSync(
      path.join(packageDir, 'agent-config.json'),
      path.join(linuxDir, 'agent-config.json')
    );

    return {
      platform: 'linux',
      directory: linuxDir,
      files: ['labmonitor-agent.service', 'control', 'postinst', 'prerm', 'install.sh', 'agent-config.json'],
      buildInstructions: 'For DEB: dpkg-deb --build package-dir LabMonitorAgent.deb'
    };
  }

  /**
   * Generate GPO deployment script
   */
  generateGPOScript(packageDir, config) {
    const content = `# LabMonitor Agent GPO Deployment Script
# Organization: ${config.organization.name}
# 
# Instructions:
# 1. Copy LabMonitorAgent.msi to a network share accessible by target computers
# 2. Create a GPO and link it to the appropriate OU
# 3. Navigate to: Computer Configuration > Policies > Software Settings > Software Installation
# 4. Right-click > New > Package
# 5. Select the MSI from the network share
# 6. Choose "Assigned" deployment method
#
# For startup script deployment:
# 1. Computer Configuration > Policies > Windows Settings > Scripts > Startup
# 2. Add this PowerShell script

param(
    [string]$MsiPath = "\\\\fileserver\\software\\LabMonitor\\LabMonitorAgent.msi"
)

$ProductName = "LabMonitor Agent"
$installed = Get-WmiObject -Class Win32_Product | Where-Object { $_.Name -like "*$ProductName*" }

if (!$installed) {
    Write-EventLog -LogName Application -Source "LabMonitor" -EventId 1001 -Message "Installing LabMonitor Agent..."
    
    Start-Process msiexec.exe -ArgumentList @(
        "/i", "`"$MsiPath`"",
        "/qn",
        "/norestart",
        "ORGANIZATION_ID=${config.organization.id}",
        "ORGANIZATION_TOKEN=${config.organization.token}",
        "SERVER_URL=${config.server.url}"
    ) -Wait
    
    Write-EventLog -LogName Application -Source "LabMonitor" -EventId 1002 -Message "LabMonitor Agent installed."
}
`;
    
    const filePath = path.join(packageDir, 'gpo', 'Deploy-GPO.ps1');
    const gpoDir = path.dirname(filePath);
    if (!fs.existsSync(gpoDir)) {
      fs.mkdirSync(gpoDir, { recursive: true });
    }
    fs.writeFileSync(filePath, content);
    
    return { type: 'gpo', path: filePath };
  }

  /**
   * Generate SCCM deployment script
   */
  generateSCCMScript(packageDir, config) {
    const content = `# LabMonitor Agent SCCM/ConfigMgr Deployment
# Organization: ${config.organization.name}
#
# Detection Method (PowerShell):
# -------------------------
# $serviceName = "LabMonitorAgent"
# $service = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
# if ($service) { return $true }
# -------------------------
#
# Install Command:
# msiexec /i LabMonitorAgent.msi /qn ORGANIZATION_ID="${config.organization.id}" ORGANIZATION_TOKEN="${config.organization.token}" SERVER_URL="${config.server.url}"
#
# Uninstall Command:
# msiexec /x {PRODUCT-GUID} /qn
#
# This PowerShell script can be used as an Application installation script

$ErrorActionPreference = "Stop"
$LogPath = "$env:ProgramData\\LabMonitor\\Install.log"

function Write-Log {
    param($Message)
    $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    "$timestamp - $Message" | Out-File -Append -FilePath $LogPath
}

try {
    Write-Log "Starting LabMonitor Agent installation"
    
    $msiPath = Join-Path $PSScriptRoot "LabMonitorAgent.msi"
    
    $arguments = @(
        "/i", "`"$msiPath`"",
        "/qn",
        "/norestart",
        "/l*v", "`"$env:ProgramData\\LabMonitor\\msi.log`"",
        "ORGANIZATION_ID=${config.organization.id}",
        "ORGANIZATION_TOKEN=${config.organization.token}",
        "SERVER_URL=${config.server.url}"
    )
    
    $process = Start-Process msiexec.exe -ArgumentList $arguments -Wait -PassThru
    
    if ($process.ExitCode -eq 0 -or $process.ExitCode -eq 3010) {
        Write-Log "Installation successful (Exit code: $($process.ExitCode))"
        exit 0
    } else {
        Write-Log "Installation failed (Exit code: $($process.ExitCode))"
        exit $process.ExitCode
    }
} catch {
    Write-Log "Error: $_"
    exit 1
}
`;
    
    const filePath = path.join(packageDir, 'sccm', 'Deploy-SCCM.ps1');
    const sccmDir = path.dirname(filePath);
    if (!fs.existsSync(sccmDir)) {
      fs.mkdirSync(sccmDir, { recursive: true });
    }
    fs.writeFileSync(filePath, content);
    
    return { type: 'sccm', path: filePath };
  }

  /**
   * Generate Intune deployment package
   */
  generateIntunePackage(packageDir, config) {
    const content = `# LabMonitor Agent Intune Deployment
# Organization: ${config.organization.name}
#
# Win32 App Settings:
# ------------------
# Install command: powershell.exe -ExecutionPolicy Bypass -File Install-LabMonitor.ps1
# Uninstall command: powershell.exe -ExecutionPolicy Bypass -File Uninstall-LabMonitor.ps1
#
# Detection Rules:
# - Rule type: File
# - Path: C:\\Program Files\\LabMonitor
# - File: LabMonitorAgent.exe
# - Detection method: File or folder exists
#
# Requirements:
# - Operating system: Windows 10 1903 or later
# - Architecture: x64
# - Disk space: 100 MB

# Install script
$ErrorActionPreference = "Stop"

$OrgId = "${config.organization.id}"
$OrgToken = "${config.organization.token}"
$ServerUrl = "${config.server.url}"

# Log function
function Write-IntuneLog {
    param($Message)
    $logPath = "$env:ProgramData\\Microsoft\\IntuneManagementExtension\\Logs\\LabMonitor.log"
    $timestamp = Get-Date -Format "yyyy-MM-dd HH:mm:ss"
    "$timestamp - $Message" | Out-File -Append -FilePath $logPath
}

try {
    Write-IntuneLog "Installing LabMonitor Agent..."
    
    $msiPath = "$PSScriptRoot\\LabMonitorAgent.msi"
    
    $process = Start-Process msiexec.exe -ArgumentList @(
        "/i", "`"$msiPath`"",
        "/qn",
        "/norestart",
        "ORGANIZATION_ID=$OrgId",
        "ORGANIZATION_TOKEN=$OrgToken",
        "SERVER_URL=$ServerUrl"
    ) -Wait -PassThru
    
    if ($process.ExitCode -eq 0 -or $process.ExitCode -eq 3010) {
        Write-IntuneLog "Installation successful"
        exit 0
    } else {
        Write-IntuneLog "Installation failed with code: $($process.ExitCode)"
        exit 1
    }
} catch {
    Write-IntuneLog "Error: $_"
    exit 1
}
`;
    
    const filePath = path.join(packageDir, 'intune', 'Install-Intune.ps1');
    const intuneDir = path.dirname(filePath);
    if (!fs.existsSync(intuneDir)) {
      fs.mkdirSync(intuneDir, { recursive: true });
    }
    fs.writeFileSync(filePath, content);
    
    return { type: 'intune', path: filePath };
  }

  /**
   * Generate Jamf deployment script
   */
  generateJamfScript(packageDir, config) {
    const content = `#!/bin/bash
# LabMonitor Agent Jamf Pro Deployment Script
# Organization: ${config.organization.name}
#
# Jamf Pro Settings:
# -----------------
# Policy: Create new policy > Scripts > Add this script
# Trigger: Enrollment Complete, Login, or Recurring Check-in
# Scope: Target computers/groups
#
# For PKG deployment:
# 1. Upload PKG to Jamf Admin
# 2. Create policy with package deployment
# 3. Configure post-install script for configuration

# Configuration
ORG_ID="${config.organization.id}"
ORG_TOKEN="${config.organization.token}"
SERVER_URL="${config.server.url}"
INSTALL_PATH="/Applications/LabMonitor.app"
CONFIG_DIR="/Library/Application Support/LabMonitor"

# Logging
LOG_FILE="/var/log/labmonitor/install.log"
mkdir -p "$(dirname "$LOG_FILE")"

log() {
    echo "$(date '+%Y-%m-%d %H:%M:%S') - $1" | tee -a "$LOG_FILE"
}

log "Starting LabMonitor Agent installation..."

# Check if running as root
if [ "$(id -u)" -ne 0 ]; then
    log "Error: Must run as root"
    exit 1
fi

# Create config directory
mkdir -p "$CONFIG_DIR"
chmod 755 "$CONFIG_DIR"

# Write configuration
cat > "$CONFIG_DIR/agent-config.json" << EOF
{
  "organization": {
    "id": "$ORG_ID",
    "name": "${config.organization.name}",
    "token": "$ORG_TOKEN"
  },
  "server": {
    "url": "$SERVER_URL"
  }
}
EOF

chmod 644 "$CONFIG_DIR/agent-config.json"

# If PKG is bundled, install it
PKG_PATH="$4" # Jamf parameter 4 for custom PKG path
if [ -n "$PKG_PATH" ] && [ -f "$PKG_PATH" ]; then
    log "Installing PKG from: $PKG_PATH"
    installer -pkg "$PKG_PATH" -target /
fi

# Verify installation
if [ -d "$INSTALL_PATH" ]; then
    log "LabMonitor Agent installed successfully"
    
    # Load LaunchDaemon
    launchctl load /Library/LaunchDaemons/com.labmonitor.agent.plist 2>/dev/null || true
    
    exit 0
else
    log "Error: Installation verification failed"
    exit 1
fi
`;
    
    const filePath = path.join(packageDir, 'jamf', 'deploy-jamf.sh');
    const jamfDir = path.dirname(filePath);
    if (!fs.existsSync(jamfDir)) {
      fs.mkdirSync(jamfDir, { recursive: true });
    }
    fs.writeFileSync(filePath, content);
    fs.chmodSync(filePath, '755');
    
    return { type: 'jamf', path: filePath };
  }

  /**
   * Generate manual deployment script
   */
  generateManualScript(packageDir, config) {
    const content = `# LabMonitor Agent Manual Deployment
# Organization: ${config.organization.name}
# Generated: ${new Date().toISOString()}

## Windows
1. Run install-silent.bat as Administrator
   OR
   Run: msiexec /i LabMonitorAgent.msi /qn ORGANIZATION_ID="${config.organization.id}" SERVER_URL="${config.server.url}"

## macOS
1. Double-click LabMonitorAgent.pkg to install
   OR
   Run: sudo installer -pkg LabMonitorAgent.pkg -target /

## Linux
1. For Debian/Ubuntu:
   sudo dpkg -i labmonitor-agent_*.deb
   
2. For RHEL/CentOS:
   sudo rpm -i labmonitor-agent-*.rpm
   
3. Manual installation:
   sudo ./install.sh

## Verification
- Windows: sc query LabMonitorAgent
- macOS: launchctl list | grep labmonitor
- Linux: systemctl status labmonitor-agent

## Configuration
Configuration file location:
- Windows: C:\\Program Files\\LabMonitor\\config\\agent-config.json
- macOS: /Library/Application Support/LabMonitor/agent-config.json
- Linux: /etc/labmonitor/agent-config.json

## Troubleshooting
Logs location:
- Windows: C:\\Program Files\\LabMonitor\\logs\\
- macOS: /var/log/labmonitor/
- Linux: /var/log/labmonitor/ or journalctl -u labmonitor-agent
`;
    
    const filePath = path.join(packageDir, 'README.md');
    fs.writeFileSync(filePath, content);
    
    return { type: 'manual', path: filePath };
  }

  /**
   * Generate README file
   */
  generateReadme(packageDir, config, result) {
    const content = `# LabMonitor Agent Deployment Package

## Organization: ${config.organizationName}
## Generated: ${new Date().toISOString()}

### Package Contents

${result.platforms.map(p => `- **${p.platform}/**
  - Files: ${p.files.join(', ')}
  - Build: ${p.buildInstructions}
`).join('\n')}

### Quick Start

#### Windows
\`\`\`powershell
cd windows
.\\Install-LabMonitor.ps1
\`\`\`

#### macOS
\`\`\`bash
cd macos
./build-pkg.sh ${config.agentVersion || '1.0.0'}
sudo installer -pkg LabMonitorAgent-*.pkg -target /
\`\`\`

#### Linux
\`\`\`bash
cd linux
sudo ./install.sh
\`\`\`

### Configuration

Server URL: ${config.serverUrl}
Organization ID: ${config.organizationId}

### Support

For deployment assistance, contact your LabMonitor administrator.
`;
    
    fs.writeFileSync(path.join(packageDir, 'DEPLOYMENT.md'), content);
  }

  /**
   * Generate GUID
   */
  generateGuid() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = Math.random() * 16 | 0;
      const v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16).toUpperCase();
    });
  }
}

module.exports = new DeploymentGenerator();

// CLI usage
if (require.main === module) {
  const generator = module.exports;
  
  generator.generateDeploymentPackage({
    organizationId: process.argv[2] || 'demo-org',
    organizationName: process.argv[3] || 'Demo Organization',
    serverUrl: process.argv[4] || 'https://labmonitor.example.com',
    platform: 'all',
    deploymentMethod: 'manual'
  }).then(result => {
    console.log('Deployment package generated:');
    console.log(JSON.stringify(result, null, 2));
  }).catch(err => {
    console.error('Error:', err);
    process.exit(1);
  });
}
