import { spawn } from "node:child_process";

const exe = `${process.env.LOCALAPPDATA}\\omp\\omp.exe`;

const child = spawn(exe, ["--mode", "rpc", "--no-tools", "--no-session"], {
  cwd: process.cwd(),
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
});

const t0 = Date.now();
let buf = "";
const seen = new Set();
let done = false;

function finish() {
  if (done) return;
  done = true;
  child.stdin.end();
  setTimeout(() => child.kill(), 500);
}

child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      console.log(`[${Date.now() - t0}ms] NON-JSON: ${line.slice(0, 300)}`);
      continue;
    }
    const a = obj.assistantMessageEvent;
    if (obj.type === "message_update" && a) {
      const k = `mu:${a.type}:${a.contentIndex ?? ""}`;
      if (!seen.has(k)) {
        seen.add(k);
        console.log(`[${Date.now() - t0}ms] message_update.${a.type} idx=${a.contentIndex}`);
        console.log("   SAMPLE:", JSON.stringify(a).slice(0, 500));
      }
      if (a.type === "text_delta") process.stdout.write(a.delta ?? "");
      continue;
    }
    console.log(`[${Date.now() - t0}ms] ${obj.type}${obj.command ? "." + obj.command : ""}${obj.success === false ? " FAILED: " + obj.error : ""}`);
    if (obj.type === "ready") {
      console.log("   READY:", JSON.stringify(obj));
      child.stdin.write(JSON.stringify({ id: "s1", type: "get_state" }) + "\n");
      child.stdin.write(JSON.stringify({ id: "p1", type: "prompt", message: "Reply with exactly: pong" }) + "\n");
    }
    if (obj.type === "prompt_result") {
      console.log("   PROMPT_RESULT:", JSON.stringify(obj));
      finish();
    }
    if (obj.type === "response" && obj.id === "s1") {
      console.log("   STATE:", JSON.stringify(obj.data).slice(0, 900));
    }
    if (obj.type === "tool_execution_start" || obj.type === "tool_execution_end") {
      console.log("   TOOL:", JSON.stringify(obj).slice(0, 400));
    }
  }
});

child.stderr.setEncoding("utf8");
child.stderr.on("data", (d) => console.log(`[stderr] ${d.slice(0, 300)}`));
child.on("exit", (code) => {
  console.log(`\n[exit ${code} at ${Date.now() - t0}ms]`);
  process.exit(0);
});
setTimeout(() => {
  console.log("\n[hard timeout 120s]");
  finish();
}, 120000);
