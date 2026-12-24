import { readControl } from "../src/background.ts";
import { writeAtomic } from "../src/config.ts";

/** Stop button: the same as `ctl stop` and the button in the admin panel. */
export const stop = (control: string) => writeAtomic(control, JSON.stringify({ ...readControl(control), enabled: false }), 0o600);
