#!/usr/bin/env bash
# Crucible wake-up watcher. Run in the background; it exits (waking the agent) only when something needs attention.
#
#   watch.sh [--project NAME] [--goal ID_PREFIX] [--ignore-need 'project/#ticket' ...]
#            [--url DASHBOARD_API_URL] [--minutes N] [--once]
#
# Dashboard address: CRUCIBLE_DASHBOARD_URL (default http://127.0.0.1:8240), or --url with the full /api/dashboard URL.
# Needs bash, curl and node.
#
# Prints one line per state change. Exit lines start with "WAKE <reason>" or "window ended".
# --once prints the current state line and exits (for a manual look, and for testing).

URL="${CRUCIBLE_DASHBOARD_URL:-http://127.0.0.1:8240}/api/dashboard"
PROJECT=""; GOAL=""; MINUTES=112; ONCE=0; IGNORE=()
while [ $# -gt 0 ]; do
  case "$1" in
    --project) PROJECT="$2"; shift 2;;
    --goal) GOAL="$2"; shift 2;;
    --ignore-need) IGNORE+=("$2"); shift 2;;
    --url) URL="$2"; shift 2;;
    --minutes) MINUTES="$2"; shift 2;;
    --once) ONCE=1; shift;;
    *) echo "unknown argument: $1" >&2; exit 2;;
  esac
done
IGN=$(IFS='|'; echo "${IGNORE[*]}")

# Reads the dashboard JSON on stdin, prints: "<wake-reason-or-ok>\t<state line>"
summarise() {
  PROJECT="$PROJECT" GOAL="$GOAL" IGN="$IGN" node -e '
    let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{
      let x; try { x=JSON.parse(s); x=x.snapshot||x; } catch(e) { console.log("error\tunreadable dashboard data"); return; }
      const P=process.env.PROJECT, G=process.env.GOAL, ign=(process.env.IGN||"").split("|").filter(Boolean);
      const mine=g=>(!P||g.project===P)&&(!G||String(g.id).startsWith(G));
      const label=o=>((o.ticket&&o.ticket.label)||o.key);
      const st=g=>(g.outcomes||[]).map(o=>label(o)+":"+(o.state||o.status||"?")+(o.rounds?"r"+o.rounds:"")).join(" ");
      const needKey=g=>g.project+"/"+((g.need&&g.need.ticket)||"-");
      const needs=(x.needsYou||[]).filter(mine).filter(g=>!ign.includes(needKey(g)));
      const known=(x.needsYou||[]).filter(mine).filter(g=>ign.includes(needKey(g)));
      const running=(x.running||[]).filter(mine);
      const active=running.filter(g=>g.state!=="waiting"&&g.state!=="blocked"&&!known.some(k=>k.id===g.id));
      const banners=(x.banners||[]).length;
      // Coarse view for change detection: delivered/blocked/held/queued matter, movement inside a ticket does not.
      const coarse=g=>g.project+"["+(g.outcomes||[]).map(o=>label(o)+":"+String(o.state||"?").replace(/^(running|developing|verifying|checking|repairing|reviewing).*/,"active")).join(" ")+"]";
      const line="needs="+(needs.map(needKey).join(",")||"-")+" banners="+banners+" | "+(running.map(g=>g.project+"["+st(g)+"]").join(" ")||"idle");
      let wake="ok";
      if (banners) wake="banner";
      else if (needs.length) wake="needs-owner";
      else if (G && !running.some(g=>String(g.id).startsWith(G))) wake="goal-ended";
      else if (!active.length) wake="idle";
      console.log(wake+"\t"+line+"\t"+running.map(coarse).join(" "));
    });'
}

fetch() { curl -s -m 20 "$URL"; }

n=0; last=""; down=0
while :; do
  body=$(fetch)
  if [ -z "$body" ]; then
    if [ $ONCE -eq 1 ]; then echo "$(date +%H:%M) [dashboard-down] no answer from $URL"; exit 1; fi
    down=$((down+1))
    if [ $down -ge 2 ]; then echo "$(date +%H:%M) WAKE dashboard-down: no answer from $URL twice in a row"; exit 0; fi
  else
    down=0
    out=$(printf '%s' "$body" | summarise)
    wake=${out%%$'\t'*}; rest=${out#*$'\t'}; line=${rest%%$'\t'*}; coarse=${rest#*$'\t'}
    if [ $ONCE -eq 1 ]; then echo "$(date +%H:%M) [$wake] $line"; exit 0; fi
    if [ "$wake" != "ok" ]; then echo "$(date +%H:%M) WAKE $wake: $line"; exit 0; fi
    if [ "$coarse" != "$last" ]; then echo "$(date +%H:%M) $line"; last="$coarse"; fi
  fi
  n=$((n+1))
  if [ $n -ge "$MINUTES" ]; then echo "$(date +%H:%M) window ended: ${line:-no data}"; exit 0; fi
  sleep 60
done
