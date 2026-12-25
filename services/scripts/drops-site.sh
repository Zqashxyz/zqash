#!/usr/bin/env bash
# A copy of the site and the panel that looks at a local node. For drops-fork.ts and bags-fork.ts.
#   scripts/drops-site.sh <empty folder> <pool.json> <public ticket key>
set -euo pipefail
B=$1 pool=$2 ticket=$3 app=$(cd "$(dirname "$0")/../.." && pwd)
mkdir -p "$B"
(cd "$app" && git ls-files -co --exclude-standard | tar -cf - -T -) | tar -xf - -C "$B"
for p in packages/account packages/swap services web; do ln -sfn "$(readlink -f "$app/$p/node_modules")" "$B/$p/node_modules"; done
cp "$pool" "$B/services/deploy/pool.mainnet.json"
sed -i "s#https://relay.zqash.xyz/main#http://127.0.0.1:9482/main#; s#a6f68636b2e6929bb8105754dfcf01dfa657ff00a02707b7c979540f2755896d#$ticket#; s#https://solana-rpc.publicnode.com#http://127.0.0.1:8899#" "$B/web/src/config.ts"
sed -i "s#https://relay.zqash.xyz#http://127.0.0.1:9482#; s#https://api.devnet.solana.com#http://127.0.0.1:8899#" "$B/web/deploy/app.caddy"
(cd "$B/web" && VITE_NETWORK=mainnet VITE_DROPS=${ZQASH_SITE_DROPS:-1} VITE_BAGS=${ZQASH_SITE_BAGS:-0} VITE_ORDERS=${ZQASH_SITE_ORDERS:-0} npx vite build)
(cd "$B/services" && node tiers/deploy/build.mjs)
cat > "$B/Caddyfile" <<EOF
{
	admin off
	auto_https off
}
http://127.0.0.1:9481 {
	@drops path /api/v1/drops /api/v1/drops/*
	handle @drops {
		uri strip_prefix /api
		reverse_proxy 127.0.0.1:9432
	}
	handle_path /api/* {
		reverse_proxy 127.0.0.1:9430
	}
	handle /admin* {
		reverse_proxy 127.0.0.1:9431
	}
$(grep -E '^(encode|@worker|@page|header @worker|header @page Content)' "$B/web/deploy/app.caddy" | sed 's/^/	/')
	handle {
		root * $B/web/dist
		try_files {path} {path}.html /index.html
		file_server
	}
}
http://127.0.0.1:9482 {
	handle_path /main/feed/* {
		reverse_proxy 127.0.0.1:8761
	}
	handle_path /main/* {
		reverse_proxy 127.0.0.1:8760
	}
}
EOF
