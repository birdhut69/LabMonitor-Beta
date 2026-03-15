#!/bin/bash
# System Setup Script for Lockstep - 100 Device Scale
# This script configures Linux system limits for production deployment
# Run as root or with sudo

set -e

echo "=========================================="
echo "Lockstep System Configuration for 100+ Devices"
echo "=========================================="

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# Check if running as root
if [ "$EUID" -ne 0 ]; then 
  echo -e "${RED}❌ Please run as root or with sudo${NC}"
  exit 1
fi

echo -e "${GREEN}✅ Running as root${NC}"

# 1. Increase File Descriptor Limits
echo ""
echo "📁 Configuring file descriptor limits..."
echo "   Required for 100+ concurrent WebSocket connections"

# Backup existing limits.conf
if [ -f /etc/security/limits.conf ]; then
  cp /etc/security/limits.conf /etc/security/limits.conf.backup.$(date +%Y%m%d)
  echo -e "${GREEN}✅ Backed up limits.conf${NC}"
fi

# Add limits if they don't exist
if ! grep -q "lockstep file descriptors" /etc/security/limits.conf; then
  cat >> /etc/security/limits.conf << EOF

# Lockstep file descriptors for 100+ device scale
* soft nofile 65536
* hard nofile 65536
root soft nofile 65536
root hard nofile 65536
EOF
  echo -e "${GREEN}✅ Added file descriptor limits (65536)${NC}"
else
  echo -e "${YELLOW}⚠️  File descriptor limits already configured${NC}"
fi

# 2. Increase System-Wide File Handles
echo ""
echo "🔧 Configuring system-wide file handles..."

if ! grep -q "fs.file-max" /etc/sysctl.conf; then
  cat >> /etc/sysctl.conf << EOF

# Lockstep system file handles
fs.file-max = 2097152
EOF
  sysctl -p
  echo -e "${GREEN}✅ Increased system file handles${NC}"
else
  echo -e "${YELLOW}⚠️  System file handles already configured${NC}"
fi

# 3. Network Performance Tuning
echo ""
echo "🌐 Tuning network performance for high-bandwidth broadcasting..."

if ! grep -q "lockstep network tuning" /etc/sysctl.conf; then
  cat >> /etc/sysctl.conf << EOF

# Lockstep network tuning for 100+ device WebRTC
net.core.rmem_max = 134217728
net.core.wmem_max = 134217728
net.ipv4.tcp_rmem = 4096 87380 67108864
net.ipv4.tcp_wmem = 4096 65536 67108864
net.core.netdev_max_backlog = 30000
net.ipv4.tcp_congestion_control = bbr
net.ipv4.tcp_notsent_lowat = 16384
EOF
  sysctl -p
  echo -e "${GREEN}✅ Applied network performance tuning${NC}"
else
  echo -e "${YELLOW}⚠️  Network tuning already configured${NC}"
fi

# 4. Configure UDP Buffer Sizes (Critical for WebRTC)
echo ""
echo "📡 Configuring UDP buffers for WebRTC media streaming..."

if ! grep -q "lockstep udp buffers" /etc/sysctl.conf; then
  cat >> /etc/sysctl.conf << EOF

# Lockstep UDP buffers for WebRTC (10000-10700 port range)
net.core.rmem_default = 262144
net.core.wmem_default = 262144
net.ipv4.udp_rmem_min = 8192
net.ipv4.udp_wmem_min = 8192
EOF
  sysctl -p
  echo -e "${GREEN}✅ Configured UDP buffers${NC}"
else
  echo -e "${YELLOW}⚠️  UDP buffers already configured${NC}"
fi

# 5. Increase Connection Tracking
echo ""
echo "🔗 Increasing connection tracking table size..."

if ! grep -q "nf_conntrack_max" /etc/sysctl.conf; then
  cat >> /etc/sysctl.conf << EOF

# Lockstep connection tracking
net.netfilter.nf_conntrack_max = 1048576
net.nf_conntrack_max = 1048576
EOF
  sysctl -p 2>/dev/null || echo -e "${YELLOW}⚠️  Connection tracking module not loaded (skip if not using iptables)${NC}"
else
  echo -e "${YELLOW}⚠️  Connection tracking already configured${NC}"
fi

# 6. Apply Current Session Limits
echo ""
echo "🚀 Applying limits to current session..."
ulimit -n 65536 || echo -e "${YELLOW}⚠️  Could not set ulimit (may require logout/login)${NC}"

# 7. Verify Configuration
echo ""
echo "=========================================="
echo "🔍 Verification"
echo "=========================================="

echo "Current file descriptor limit: $(ulimit -n)"
echo "System max file handles: $(cat /proc/sys/fs/file-max)"
echo "TCP receive buffer max: $(cat /proc/sys/net/core/rmem_max)"
echo "TCP send buffer max: $(cat /proc/sys/net/core/wmem_max)"

# 8. Firewall Configuration
echo ""
echo "=========================================="
echo "🔥 Firewall Configuration Required"
echo "=========================================="
echo ""
echo "You need to open the following ports:"
echo "  • 4000/tcp  - Backend API"
echo "  • 4002/tcp  - SFU Signaling Server"
echo "  • 10000-10700/udp - WebRTC Media"
echo ""
echo "For UFW (Ubuntu):"
echo "  sudo ufw allow 4000/tcp"
echo "  sudo ufw allow 4002/tcp"
echo "  sudo ufw allow 10000:10700/udp"
echo ""
echo "For firewalld (CentOS/RHEL):"
echo "  sudo firewall-cmd --permanent --add-port=4000/tcp"
echo "  sudo firewall-cmd --permanent --add-port=4002/tcp"
echo "  sudo firewall-cmd --permanent --add-port=10000-10700/udp"
echo "  sudo firewall-cmd --reload"
echo ""

# 9. Docker Configuration (if Docker is installed)
if command -v docker &> /dev/null; then
  echo "=========================================="
  echo "🐳 Docker Configuration"
  echo "=========================================="
  echo ""
  echo "Add to your docker-compose.yml or docker run command:"
  echo ""
  echo "  ulimits:"
  echo "    nofile:"
  echo "      soft: 65536"
  echo "      hard: 65536"
  echo ""
fi

# 10. Summary
echo "=========================================="
echo "✅ Configuration Complete!"
echo "=========================================="
echo ""
echo "Next steps:"
echo "  1. Logout and login again (or reboot) to apply limits"
echo "  2. Verify with: ulimit -n (should show 65536)"
echo "  3. Configure firewall ports as shown above"
echo "  4. Set environment variables in backend/.env:"
echo "     MEDIASOUP_WORKERS=6"
echo "     MEDIASOUP_RTC_MAX_PORT=10700"
echo "  5. Test with: npm run test:broadcast:load"
echo ""
echo -e "${GREEN}🚀 System ready for 100+ device deployment!${NC}"
