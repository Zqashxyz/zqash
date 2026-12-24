// New admin password: reads it from standard input and stores only the hash.  node password.mjs <file> < password
import { readFileSync } from "node:fs";
import { writePassword } from "../auth.ts";

writePassword(process.argv[2]!, readFileSync(0, "utf8").replace(/\r?\n$/, ""));
console.log("password saved, a restart of the admin panel closes old sessions");
