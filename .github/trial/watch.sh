#!/bin/bash
# Runs the given command, notes the biggest processes every 5 s, and stops it before the Mac stops answering.
"$@" > /tmp/tests.log 2>&1 &
main=$!
start=$(date +%s)
while kill -0 $main 2>/dev/null; do
  sleep 5
  now=$(( $(date +%s) - start ))
  used=$(ps -axo rss | awk 'NR>1 {s+=$1} END {print int(s/1024)}')
  echo "$now s, $used MB in all, $(ps -ax | wc -l | tr -d ' ') processes, $(sysctl -n vm.swapusage), load $(sysctl -n vm.loadavg)"
  ps -axo rss,etime,args | grep -v "ps -axo" | sort -rn | head -4 | awk '{printf "    %d MB %s %s %s\n", $1/1024, $2, $3, $NF}' | cut -c1-220
  if [ $used -gt 11500 ] || [ $now -gt 1500 ]; then
    echo "STOPPED at $now s"; ps -axo rss,etime,args | grep "[t]est.ts" | cut -c1-250
    pkill -KILL -f "^[^ ]*node "; break
  fi
done > /tmp/watch.log 2>&1
awk '/STOPPED/ {p=1} p' /tmp/watch.log; echo "--- every fourth look"; grep -A4 " in all" /tmp/watch.log | awk '/ in all/ {n++} n%4==1' | tail -400
echo "--- tests"; grep -E "✖|ℹ|# (pass|fail)|not ok" /tmp/tests.log | head -60; tail -30 /tmp/tests.log | cut -c1-300
