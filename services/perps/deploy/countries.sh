#!/usr/bin/env bash
# Puts the file "address, country" on the server. Once before the first start, then once a month: addresses move between countries.
# DB-IP Lite, https://db-ip.com, CC BY 4.0: the link to them stands in How it works.
#   perps/deploy/countries.sh <ssh key> <root@server>
#   ZQASH_ROOT=/opt/zqash-main: the second copy on the same server
set -euo pipefail
key=$1 host=$2 R=${ZQASH_ROOT:-/opt/zqash} d=$(mktemp -d)
curl -fsSL "https://download.db-ip.com/free/dbip-country-lite-$(date -u +%Y-%m).csv.gz" -o "$d/c.csv.gz"
gunzip "$d/c.csv.gz"
n=$(wc -l < "$d/c.csv")
[ "$n" -gt 300000 ] || { echo "only $n lines, the file on the server stays" >&2; exit 1; }
grep -q ',US$' "$d/c.csv" && grep -q ',DE$' "$d/c.csv"
s="ssh -i $key -o IdentitiesOnly=yes -o BatchMode=yes $host"
$s "install -d -m 755 $R/data/countries"
scp -q -i "$key" -o IdentitiesOnly=yes "$d/c.csv" "$host:$R/data/countries/next.csv"
# The service sees a new file by itself.
$s "chmod 644 $R/data/countries/next.csv && mv $R/data/countries/next.csv $R/data/countries/countries.csv"
echo "countries: $n lines"
