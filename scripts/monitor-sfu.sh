#!/bin/bash
# Enhanced Monitoring Script for Lockstep SFU Server
# Monitors system resources, connection counts, and broadcasting metrics
# Run this in a separate terminal during broadcast testing

set -e

# Configuration
SFU_URL=${SFU_URL:-http://localhost:4002}
BACKEND_URL=${BACKEND_URL:-http://localhost:4000}
REFRESH_INTERVAL=${REFRESH_INTERVAL:-2}
LOG_FILE=${LOG_FILE:-logs/monitoring.log}

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
MAGENTA='\033[0;35m'
CYAN='\033[0;36m'
WHITE='\033[1;37m'
NC='\033[0m' # No Color

# Create logs directory if not exists
mkdir -p "$(dirname "$LOG_FILE")"

# Function to get timestamp
timestamp() {
  date '+%Y-%m-%d %H:%M:%S'
}

# Function to log message
log() {
  echo "[$(timestamp)] $1" >> "$LOG_FILE"
}

# Function to get SFU stats
get_sfu_stats() {
  curl -s "${SFU_URL}/stats" 2>/dev/null || echo '{"error":"SFU not available"}'
}

# Function to get backend health
get_backend_health() {
  curl -s "${BACKEND_URL}/health/metrics" 2>/dev/null || echo '{"error":"Backend not available"}'
}

# Function to get system CPU usage
get_cpu_usage() {
  if [[ "$OSTYPE" == "darwin"* ]]; then
    # macOS
    ps -A -o %cpu | awk '{s+=$1} END {print s}'
  else
    # Linux
    grep 'cpu ' /proc/stat | awk '{usage=($2+$4)*100/($2+$4+$5)} END {print usage}'
  fi
}

# Function to get memory usage
get_memory_usage() {
  if [[ "$OSTYPE" == "darwin"* ]]; then
    # macOS
    vm_stat | perl -ne '/page size of (\d+)/ and $size=$1; /Pages\s+([^:]+)[^\d]+(\d+)/ and printf("%.2f\n", $2 * $size / 1073741824);' | awk '{s+=$1} END {print s}'
  else
    # Linux
    free -g | awk '/^Mem:/ {print $3}'
  fi
}

# Function to get network bandwidth (approximate)
get_network_stats() {
  if [[ "$OSTYPE" == "darwin"* ]]; then
    netstat -ib | awk '/en0/ {print $7, $10}' | head -1
  else
    cat /proc/net/dev | grep -E "eth0|ens|enp" | head -1 | awk '{print $2, $10}'
  fi
}

# Function to get WebRTC port usage
get_port_usage() {
  if command -v lsof &> /dev/null; then
    lsof -i UDP:10000-10700 2>/dev/null | wc -l
  else
    netstat -an 2>/dev/null | grep -c "10[0-6][0-9][0-9]" || echo "0"
  fi
}

# Function to get process info
get_process_info() {
  local process_name=$1
  if pgrep -f "$process_name" > /dev/null; then
    ps aux | grep -E "$process_name" | grep -v grep | awk '{printf "CPU: %s%% MEM: %s%% PID: %s\n", $3, $4, $2}' | head -1
  else
    echo "Not running"
  fi
}

# Clear screen and print header
print_header() {
  clear
  echo -e "${WHITE}=========================================="
  echo -e "🔍 Lockstep Broadcasting Monitor"
  echo -e "==========================================${NC}"
  echo -e "Time: ${CYAN}$(date '+%Y-%m-%d %H:%M:%S')${NC}"
  echo -e "Refresh: ${CYAN}${REFRESH_INTERVAL}s${NC} | Log: ${CYAN}${LOG_FILE}${NC}"
  echo ""
}

# Main monitoring loop
monitor() {
  local iteration=0
  
  while true; do
    print_header
    
    # System Resources
    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "${WHITE}📊 SYSTEM RESOURCES${NC}"
    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    
    CPU=$(get_cpu_usage)
    MEM=$(get_memory_usage)
    
    # Color code based on thresholds
    if (( $(echo "$CPU > 80" | bc -l 2>/dev/null || echo "0") )); then
      CPU_COLOR=$RED
    elif (( $(echo "$CPU > 60" | bc -l 2>/dev/null || echo "0") )); then
      CPU_COLOR=$YELLOW
    else
      CPU_COLOR=$GREEN
    fi
    
    echo -e "CPU Usage:    ${CPU_COLOR}${CPU}%${NC}"
    echo -e "Memory:       ${GREEN}${MEM} GB${NC}"
    echo -e "File Handles: $(ulimit -n)"
    
    NETWORK_STATS=$(get_network_stats)
    echo -e "Network I/O:  ${CYAN}${NETWORK_STATS}${NC}"
    
    # SFU Server Status
    echo ""
    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "${WHITE}🎥 SFU SERVER (Port 4002)${NC}"
    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    
    SFU_STATS=$(get_sfu_stats)
    
    if echo "$SFU_STATS" | grep -q "error"; then
      echo -e "Status:       ${RED}❌ Offline${NC}"
      log "ERROR: SFU server not responding"
    else
      echo -e "Status:       ${GREEN}✅ Online${NC}"
      
      # Parse JSON stats
      ROOMS=$(echo "$SFU_STATS" | grep -o '"rooms":[0-9]*' | grep -o '[0-9]*' || echo "0")
      PRODUCERS=$(echo "$SFU_STATS" | grep -o '"producers":[0-9]*' | grep -o '[0-9]*' || echo "0")
      CONSUMERS=$(echo "$SFU_STATS" | grep -o '"consumers":[0-9]*' | grep -o '[0-9]*' || echo "0")
      TRANSPORTS=$(echo "$SFU_STATS" | grep -o '"transports":[0-9]*' | grep -o '[0-9]*' || echo "0")
      
      # Color code consumers based on scale
      if [ "$CONSUMERS" -ge 150 ]; then
        CONSUMER_COLOR=$RED
        log "WARNING: High consumer count: $CONSUMERS"
      elif [ "$CONSUMERS" -ge 100 ]; then
        CONSUMER_COLOR=$YELLOW
      else
        CONSUMER_COLOR=$GREEN
      fi
      
      echo -e "Active Rooms: ${GREEN}${ROOMS}${NC}"
      echo -e "Producers:    ${GREEN}${PRODUCERS}${NC} (teachers broadcasting)"
      echo -e "Consumers:    ${CONSUMER_COLOR}${CONSUMERS}${NC} (students viewing)"
      echo -e "Transports:   ${CYAN}${TRANSPORTS}${NC}"
      
      # Calculate device capacity
      if [ "$CONSUMERS" -gt 0 ]; then
        CAPACITY=$((CONSUMERS * 100 / 200))
        echo -e "Capacity:     ${MAGENTA}${CAPACITY}%${NC} (max 200 devices)"
      fi
    fi
    
    SFU_PROCESS=$(get_process_info "sfu.*server\.js")
    echo -e "Process:      ${CYAN}${SFU_PROCESS}${NC}"
    
    # WebRTC Ports
    echo ""
    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "${WHITE}📡 WEBRTC PORTS${NC}"
    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    
    PORT_USAGE=$(get_port_usage)
    PORT_CAPACITY=$((PORT_USAGE * 100 / 700))
    
    if [ "$PORT_USAGE" -ge 600 ]; then
      PORT_COLOR=$RED
      log "WARNING: High port usage: $PORT_USAGE/700"
    elif [ "$PORT_USAGE" -ge 400 ]; then
      PORT_COLOR=$YELLOW
    else
      PORT_COLOR=$GREEN
    fi
    
    echo -e "Port Range:   10000-10700 (700 available)"
    echo -e "Ports in Use: ${PORT_COLOR}${PORT_USAGE}${NC}"
    echo -e "Capacity:     ${PORT_COLOR}${PORT_CAPACITY}%${NC}"
    
    # Backend API Status
    echo ""
    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "${WHITE}🔧 BACKEND API (Port 4000)${NC}"
    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    
    BACKEND_HEALTH=$(get_backend_health)
    
    if echo "$BACKEND_HEALTH" | grep -q "error"; then
      echo -e "Status:       ${RED}❌ Offline${NC}"
      log "ERROR: Backend API not responding"
    else
      echo -e "Status:       ${GREEN}✅ Online${NC}"
      
      UPTIME=$(echo "$BACKEND_HEALTH" | grep -o '"uptime":[0-9]*' | grep -o '[0-9]*' || echo "0")
      UPTIME_MIN=$((UPTIME / 60))
      
      echo -e "Uptime:       ${GREEN}${UPTIME_MIN} minutes${NC}"
    fi
    
    BACKEND_PROCESS=$(get_process_info "node.*index\.js")
    echo -e "Process:      ${CYAN}${BACKEND_PROCESS}${NC}"
    
    # Recommendations
    echo ""
    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "${WHITE}💡 RECOMMENDATIONS${NC}"
    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    
    # CPU recommendations
    if (( $(echo "$CPU > 80" | bc -l 2>/dev/null || echo "0") )); then
      echo -e "${RED}⚠️  CPU usage high! Consider:${NC}"
      echo -e "   • Increase MEDIASOUP_WORKERS"
      echo -e "   • Scale horizontally (add SFU server)"
    fi
    
    # Consumer recommendations
    if [ "$CONSUMERS" -ge 150 ]; then
      echo -e "${RED}⚠️  Approaching max capacity! Consider:${NC}"
      echo -e "   • Deploy second SFU server"
      echo -e "   • Use multi-node setup with Redis"
    elif [ "$CONSUMERS" -ge 100 ]; then
      echo -e "${YELLOW}⚠️  High load detected:${NC}"
      echo -e "   • Monitor CPU and bandwidth closely"
      echo -e "   • Prepare scaling plan if needed"
    fi
    
    # Port recommendations
    if [ "$PORT_USAGE" -ge 600 ]; then
      echo -e "${RED}⚠️  Port exhaustion risk! Consider:${NC}"
      echo -e "   • Increase MEDIASOUP_RTC_MAX_PORT to 11000"
      echo -e "   • Deploy second SFU with different port range"
    fi
    
    # All good
    if (( $(echo "$CPU < 60" | bc -l 2>/dev/null || echo "1") )) && [ "$CONSUMERS" -lt 100 ] && [ "$PORT_USAGE" -lt 400 ]; then
      echo -e "${GREEN}✅ All systems operating normally${NC}"
    fi
    
    # Footer
    echo ""
    echo -e "${YELLOW}━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━${NC}"
    echo -e "Press ${CYAN}Ctrl+C${NC} to stop monitoring"
    
    # Sleep before next iteration
    sleep "$REFRESH_INTERVAL"
    iteration=$((iteration + 1))
  done
}

# Trap Ctrl+C
trap 'echo -e "\n${GREEN}Monitoring stopped${NC}"; exit 0' INT

# Check dependencies
if ! command -v curl &> /dev/null; then
  echo -e "${RED}Error: curl is required but not installed${NC}"
  exit 1
fi

# Start monitoring
echo -e "${GREEN}Starting Lockstep monitoring...${NC}"
log "INFO: Monitoring started"
monitor
