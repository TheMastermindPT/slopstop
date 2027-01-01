// A program in Claude's place. argv: <scenario file> <the real arguments...>. It never talks to
// the network. It reports what it was given beside the scenario file and then plays the steps.
import { spawn } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const scenarioFile = process.argv[2];
const { steps, answersStop, interruptedLine } = JSON.parse(readFileSync(scenarioFile, "utf8"));
const promptFile = process.argv[process.argv.indexOf("--system-prompt-file") + 1];

appendFileSync(`${scenarioFile}.starts`, `${process.pid}\n`);
writeFileSync(
  `${scenarioFile}.started`,
  JSON.stringify({
    arguments: process.argv.slice(3),
    environment: process.env,
    folder: process.cwd(),
    folderEntries: readdirSync(process.cwd()),
    systemPrompt: readFileSync(promptFile, "utf8"),
  }),
);

const write = (bytes) => new Promise((resolve) => process.stdout.write(bytes, resolve));
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

let asked = false;
let arrived = "";
let askedNow = () => undefined;
const question = new Promise((resolve) => {
  askedNow = resolve;
});
process.stdin.setEncoding("utf8");
process.stdin.on("data", async (data) => {
  arrived += data;
  const lines = arrived.split("\n");
  arrived = lines.pop();
  for (const line of lines) {
    appendFileSync(`${scenarioFile}.received`, `${line}\n`);
    const message = JSON.parse(line);
    if (message.type === "user" && !asked) {
      asked = true;
      askedNow();
    }
    if (message.type === "control_request" && answersStop) {
      await write(`${JSON.stringify(interruptedLine)}\n`);
      process.exit(1);
    }
  }
});
// Like the real program, it ends when its input ends; a stubborn one stays.
process.stdin.on("end", () => {
  if (answersStop) process.exit(0);
});
const stayAlive = setInterval(() => undefined, 1000);

async function play(step) {
  if (step.line !== undefined) await write(`${JSON.stringify(step.line)}\n`);
  if (step.base64 !== undefined) await write(Buffer.from(step.base64, "base64"));
  if (step.pause !== undefined) await pause(step.pause);
  if (step.child === true) {
    // Node ends its attached children itself on Windows; a detached one only the app can end.
    const child = spawn(process.execPath, ["-e", "setInterval(() => undefined, 1000)"], {
      stdio: "ignore",
      detached: true,
      windowsHide: true,
    });
    writeFileSync(`${scenarioFile}.child`, String(child.pid));
  }
  if (step.exit !== undefined) process.exit(step.exit);
}

// The opening report may come before the question; everything after it waits for the question.
for (const [index, step] of steps.entries()) {
  if (index === 1) await question;
  await play(step);
}
if (answersStop === false) await new Promise(() => stayAlive);
