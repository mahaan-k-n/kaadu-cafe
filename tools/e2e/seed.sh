#!/bin/bash
# places two guest orders (T02, T05) and one bay order for the live demo server
cd /tmp/e2e; rm -f cj
curl -s -c cj -H 'content-type: application/json' -d '{"handle":"owner","pin":"482916"}' localhost:8780/api/auth/login >/dev/null
QR=$(curl -s -b cj localhost:8780/api/staff/qr)
tok(){ echo "$QR" | python3 -c "import sys,json; print([p['token'] for p in json.load(sys.stdin)['places'] if p['id']=='$1'][0])"; }
S=$RANDOM$RANDOM
for spec in "T02|idli:2,coffee:1|dine" "T05|masala:1,coffee:2|dine" "P1|idli:1|take"; do
  IFS='|' read pl items mode <<< "$spec"
  it=$(python3 -c "import json;print(json.dumps([{'id':x.split(':')[0],'qty':int(x.split(':')[1])} for x in '$items'.split(',')]))")
  curl -s -H 'content-type: application/json' -d "{\"t\":\"$(tok $pl)\",\"idem\":\"seed-$S-$pl\",\"mode\":\"$mode\",\"items\":$it,\"phone\":\"9876543210\"}" localhost:8780/api/orders | head -c 90; echo
done
