// The country of an address, from a file on our own disk: nobody else is asked about a visitor.
// The file is DB-IP Lite (https://db-ip.com, CC BY 4.0): "first,last,country" lines, sorted, IPv4 and IPv6 together.
import { isIPv4, isIPv6 } from "node:net";

/** GUM does not serve these: section 1.7 of gum.ag/terms-of-use of December 2026. Ukraine is closed as a whole, because a country is all an address tells, and they close a part of it. */
export const CLOSED = new Set("US SG CN BY MM CI CU CD KP IR IQ LY ML NI SO SD SY YE ZW UA".split(" "));
/** Territories of the United States. */
for (const c of ["PR", "GU", "VI", "AS", "MP", "UM"]) CLOSED.add(c);

const v4 = (s: string) => s.split(".").reduce((n, x) => n * 256 + Number(x), 0);
/** The first 64 bits: nobody gives out less than that. */
function v6(s: string): bigint {
  const [a = "", b] = s.toLowerCase().split("%")[0]!.split("::"), left = a ? a.split(":") : [], right = b ? b.split(":") : [];
  const all = b === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length - (s.includes(".") ? 1 : 0))).fill("0"), ...right];
  return all.slice(0, 4).reduce((n, x) => (n << 16n) | BigInt(parseInt(x || "0", 16)), 0n);
}
export class Countries {
  #a4: { from: number; to: number; c: string }[] = [];
  #a6: { from: bigint; to: bigint; c: string }[] = [];
  constructor(csv: string) {
    for (const line of csv.split("\n")) {
      const [from, to, c] = line.trim().replaceAll('"', "").split(",");
      if (!from || !to || !/^[A-Z]{2}$/.test(c ?? "")) continue;
      if (isIPv4(from)) this.#a4.push({ from: v4(from), to: v4(to), c: c! });
      else if (isIPv6(from)) this.#a6.push({ from: v6(from), to: v6(to), c: c! });
    }
    if (this.#a4.length < 2) throw new Error("countries: the file is empty");
    this.#a4.sort((x, y) => x.from - y.from);
    this.#a6.sort((x, y) => (x.from < y.from ? -1 : 1));
  }
  /** undefined: unknown. */
  of(ip: string): string | undefined {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1] ?? ip;
    const c = isIPv4(mapped) ? find(this.#a4, v4(mapped)) : isIPv6(mapped) ? find(this.#a6, v6(mapped)) : undefined;
    return c === "ZZ" ? undefined : c;
  }
}
function find<T extends number | bigint>(l: { from: T; to: T; c: string }[], x: T): string | undefined {
  let a = 0, b = l.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (l[m]!.from <= x) a = m + 1;
    else b = m;
  }
  const r = l[a - 1];
  return r && x <= r.to ? r.c : undefined;
}
