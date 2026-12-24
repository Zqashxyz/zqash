// Daily backup: settings, project keys, ticket records, admin journal, background operations account.
//   node backup.mjs            now and then every 24 hours
//   node backup.mjs once       one copy
//   node backup.mjs verify <archive>
// The relayer queue (relay.sqlite) is NOT copied on purpose: the relayer promises to erase a request after a day, a copy would keep it.
// Losing the queue is harmless: the user account sends the request again. Pool data (feed) is rebuilt from the chain.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SRC = process.env.BACKUP_SRC ?? "/src", OUT = process.env.BACKUP_OUT ?? "/backups", STATUS = process.env.BACKUP_STATUS ?? "/status", KEEP = Number(process.env.BACKUP_KEEP ?? 7);
const WHAT = ["etc", "keys", "data/settings", "data/tiers", "data/admin", "data/background", "data/relay/spent-tickets.sqlite"];
const files = (p) => (!existsSync(p) ? [] : lstatSync(p).isDirectory() ? readdirSync(p).flatMap((n) => files(join(p, n))) : lstatSync(p).isFile() ? [p] : []);
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

/** The database is open and locked by the service. We copy it with its journal and check the copy; if we hit a write, we try again. */
function copyDb(from, to) {
  for (let i = 0; i < 20; i++) {
    for (const end of ["", "-journal"]) {
      rmSync(to + end, { force: true });
      if (existsSync(from + end)) copyFileSync(from + end, to + end);
    }
    try {
      const db = new DatabaseSync(to), ok = db.prepare("PRAGMA integrity_check").get().integrity_check === "ok";
      db.close();
      if (ok) return rmSync(to + "-journal", { force: true });
    } catch {}
    execFileSync("sleep", ["0.3"]);
  }
  throw new Error("the database was not copied intact: " + relative(SRC, from));
}
function once() {
  const dir = mkdtempSync(join(tmpdir(), "copy-")), stamp = new Date().toISOString().replace(/[-:]|\.\d+/g, ""), sums = {};
  try {
    for (const w of WHAT) for (const f of files(join(SRC, w))) {
      if (/-journal$|\.tmp$/.test(f)) continue;
      const name = relative(SRC, f), to = join(dir, name);
      mkdirSync(dirname(to), { recursive: true });
      if (f.endsWith(".sqlite")) copyDb(f, to);
      else copyFileSync(f, to);
      sums[name] = sha(to);
    }
    if (!Object.keys(sums).some((n) => n.startsWith("keys/"))) throw new Error("no keys in the copy");
    writeFileSync(join(dir, "MANIFEST.json"), JSON.stringify(sums, null, 1));
    const path = join(OUT, `zqash-${stamp}.tar.gz`);
    execFileSync("tar", ["-czf", path + ".new", "--mode=go=", "-C", dir, "."]);
    verify(path + ".new");
    renameSync(path + ".new", path);
    const old = readdirSync(OUT).filter((n) => /^zqash-.*\.tar\.gz$/.test(n)).sort().slice(0, -KEEP);
    for (const n of old) rmSync(join(OUT, n));
    console.log(JSON.stringify({ service: "backup", message: "backup is ready", file: path, files: Object.keys(sums).length, bytes: statSync(path).size }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/** Unpack, compare checksums, open the databases. */
function verify(archive) {
  const dir = mkdtempSync(join(tmpdir(), "verify-"));
  try {
    execFileSync("tar", ["-xzf", archive, "-C", dir, "--no-same-owner"]);
    const sums = JSON.parse(readFileSync(join(dir, "MANIFEST.json"), "utf8"));
    for (const [n, want] of Object.entries(sums)) {
      if (sha(join(dir, n)) !== want) throw new Error("checksum mismatch: " + n);
      if (!n.endsWith(".sqlite")) continue;
      const db = new DatabaseSync(join(dir, n), { readOnly: true });
      if (db.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") throw new Error("the database is damaged: " + n);
      db.close();
    }
    return Object.keys(sums).length;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const [cmd, arg] = process.argv.slice(2);
if (cmd === "verify") console.log("archive is intact, files:", verify(arg));
else if (cmd === "once") once();
else for (;;) {
  try {
    once();
  } catch (e) {
    console.log(JSON.stringify({ service: "backup", message: "backup failed", error: e.message }));
    // Same format as the other services: the error shows up in the admin panel.
    if (existsSync(STATUS)) appendFileSync(join(STATUS, "errors-backup.jsonl"), JSON.stringify({ service: "backup", at: Math.floor(Date.now() / 1000), message: "backup failed", error: String(e.message).slice(0, 200) }) + "\n");
  }
  await new Promise((r) => setTimeout(r, 86_400_000));
}
