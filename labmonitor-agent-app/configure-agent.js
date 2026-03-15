#!/usr/bin/env node
/**
 * LabMonitor Agent - Quick Configuration Script
 * 
 * Run with: node configure-agent.js
 * 
 * This script helps configure the agent to connect to your backend server.
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const os = require('os');
const { execSync } = require('child_process');

const CONFIG_PATH = path.join(__dirname, 'config', 'backend.json');

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout
});

function question(prompt) {
  return new Promise(resolve => {
    rl.question(prompt, resolve);
  });
}

function getLocalIP() {
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return null;
}

function detectBackend(backendUrl) {
  return new Promise((resolve) => {
    try {
      const http = backendUrl.startsWith('https') ? require('https') : require('http');
      const url = new URL(backendUrl + '/api/health');
      
      const req = http.get(url, { timeout: 3000 }, (res) => {
        resolve(res.statusCode === 200);
      });
      
      req.on('error', () => resolve(false));
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
    } catch (e) {
      resolve(false);
    }
  });
}

async function main() {
  console.log('\n');
  console.log('╔══════════════════════════════════════════════════════════════╗');
  console.log('║           LabMonitor Agent - Configuration Setup            ║');
  console.log('╚══════════════════════════════════════════════════════════════╝');
  console.log('');
  
  // Read current config
  let currentConfig = {};
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    currentConfig = JSON.parse(raw);
  } catch (e) {
    console.log('⚠️  No existing configuration found, creating new one...\n');
  }
  
  const currentUrl = currentConfig.backendUrl || 'http://localhost:4000';
  const localIP = getLocalIP();
  
  console.log('📍 Current Configuration:');
  console.log(`   Backend URL: ${currentUrl}`);
  console.log(`   Your Local IP: ${localIP || 'Unable to detect'}`);
  console.log('');
  
  // Test current connection
  console.log('🔍 Testing connection to current backend...');
  const currentWorks = await detectBackend(currentUrl);
  if (currentWorks) {
    console.log(`✅ Successfully connected to ${currentUrl}`);
    const keepCurrent = await question('\nKeep current configuration? (Y/n): ');
    if (keepCurrent.toLowerCase() !== 'n') {
      console.log('\n✅ Configuration unchanged. Agent is ready!');
      rl.close();
      return;
    }
  } else {
    console.log(`❌ Cannot connect to ${currentUrl}`);
  }
  
  console.log('\n📡 Enter your backend server details:');
  console.log('   (The computer running the LabMonitor backend)');
  console.log('');
  
  // Get backend IP
  let backendIP = await question('Backend Server IP Address (or hostname): ');
  backendIP = backendIP.trim() || 'localhost';
  
  // Get backend port
  let backendPort = await question('Backend Port [4000]: ');
  backendPort = backendPort.trim() || '4000';
  
  // Determine protocol
  let useHttps = await question('Use HTTPS? (y/N): ');
  const protocol = useHttps.toLowerCase() === 'y' ? 'https' : 'http';
  
  const newBackendUrl = `${protocol}://${backendIP}:${backendPort}`;
  
  console.log(`\n🔍 Testing connection to ${newBackendUrl}...`);
  const newWorks = await detectBackend(newBackendUrl);
  
  if (newWorks) {
    console.log(`✅ Successfully connected to backend!`);
  } else {
    console.log(`⚠️  Could not connect to ${newBackendUrl}`);
    console.log('   Make sure the backend server is running.');
    const proceed = await question('\nSave this configuration anyway? (y/N): ');
    if (proceed.toLowerCase() !== 'y') {
      console.log('\n❌ Configuration cancelled.');
      rl.close();
      return;
    }
  }
  
  // Save configuration
  const newConfig = {
    ...currentConfig,
    backendUrl: newBackendUrl
  };
  
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(newConfig, null, 2), 'utf8');
    console.log('\n✅ Configuration saved successfully!');
    console.log(`   Backend URL: ${newBackendUrl}`);
    console.log('');
    console.log('📋 Next Steps:');
    console.log('   1. Start the agent: npm start');
    console.log('   2. Or build for production: npm run build');
    console.log('');
  } catch (e) {
    console.log(`\n❌ Failed to save configuration: ${e.message}`);
  }
  
  // Ask about auto-start
  console.log('');
  const setupAutoStart = await question('Would you like to enable auto-start on boot? (y/N): ');
  
  if (setupAutoStart.toLowerCase() === 'y') {
    console.log('\n📌 Auto-Start Instructions:');
    
    if (process.platform === 'darwin') {
      console.log('   macOS: Run the install script after building:');
      console.log('   ./install_macos_service.sh');
    } else if (process.platform === 'win32') {
      console.log('   Windows: Run as Administrator after building:');
      console.log('   .\\install_windows_service.bat');
    } else {
      console.log('   Linux: Run the install script after building:');
      console.log('   sudo ./install_linux_service.sh');
    }
  }
  
  console.log('\n✅ Setup complete!\n');
  rl.close();
}

main().catch(err => {
  console.error('Error:', err);
  rl.close();
  process.exit(1);
});
