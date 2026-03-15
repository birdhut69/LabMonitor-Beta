#!/bin/bash
# run_test.sh: run the agent simulator and capture simple system metrics
# Usage: ./run_test.sh 100
COUNT=${1:-50}
BACKEND=${2:-http://127.0.0.1:5001}

OUTPUT_DIR="$(pwd)/results-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUTPUT_DIR"

echo "Running load test: count=$COUNT backend=$BACKEND"

# Start resource monitor (vm_stat + ps) in background
(while true; do date +"%s %Y-%m-%dT%H:%M:%S"; ps -eo pid,comm,%cpu,%mem --sort=-%cpu | head -n 20; vm_stat | head -n 20; echo "----"; sleep 2; done) > "$OUTPUT_DIR/sys.txt" &
MON_PID=$!

# Run simulator
node agent_simulator.js --count=$COUNT --backend=$BACKEND --sse=true --ws=false > "$OUTPUT_DIR/sim.log" 2>&1 &
SIM_PID=$!

# Let it run for 60 seconds
sleep 60

# Capture a final ps/top snapshot
ps -eo pid,comm,%cpu,%mem --sort=-%cpu | head -n 50 > "$OUTPUT_DIR/final_ps.txt"

# Stop simulator
kill $SIM_PID 2>/dev/null || true
sleep 1
kill $MON_PID 2>/dev/null || true

echo "Results saved in $OUTPUT_DIR"
