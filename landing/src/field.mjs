// One field of a JSON object from stdin: node src/field.mjs <name>
import fs from 'fs';
const v = JSON.parse(fs.readFileSync(0, 'utf8'))[process.argv[2]];
process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v ?? null));
