import { createRequire, syncBuiltinESMExports } from "node:module";

/**
 * For a test run over changed source (mutation): nothing in it can start or end a process, whatever
 * the change is. Each way to do so throws instead.
 */
const childProcess = createRequire(import.meta.url)("node:child_process") as Record<
  string,
  unknown
>;

const refuse = (name: string) => () => {
  throw new Error(`This run starts and ends no process: ${name} was called.`);
};

for (const name of [
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
  "ChildProcess",
])
  childProcess[name] = refuse(name);
// The named imports of the module follow.
syncBuiltinESMExports();
process.kill = refuse("process.kill");
