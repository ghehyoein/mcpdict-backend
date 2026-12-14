// Keep the existing scheduler entry point while sharing staging and verification
// with the Docker-based database builder.
import { join } from "node:path";

const child = Bun.spawn(["python3", join(import.meta.dir, "update_data.py"), ...Bun.argv.slice(2)], {
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(await child.exited);
