import { spawn } from "node:child_process";

const exe = `${process.env.LOCALAPPDATA}\\omp\\omp.exe`;
const child = spawn(exe, ["--mode", "rpc", "--no-session", "--auto-approve", "--approval-mode", "yolo"], {
  cwd: process.cwd(),
  stdio: ["pipe", "pipe", "pipe"],
  windowsHide: true,
});

const t0 = Date.now();
let buf = "";
let phase = "tools";
const printed = new Set();

function once(key, obj, limit = 900) {
  if (printed.has(key)) return;
  printed.add(key);
  console.log(`\n### ${key}\n${JSON.stringify(obj).slice(0, limit)}`);
}

child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let o;
    try { o = JSON.parse(line); } catch { console.log("NON-JSON:", line.slice(0, 200)); continue; }

    if (o.type === "ready") {
      console.log("ready", JSON.stringify(o));
      child.stdin.write(JSON.stringify({ id: "p1", type: "prompt", message: "Use the bash tool to run: echo hello-from-micahub. Then reply DONE." }) + "\n");
    }
    if (o.type === "message_end") once("message_end:" + (o.message?.role ?? "?"), o, 1200);
    if (o.type === "tool_execution_start") once("tool_execution_start", o, 1200);
    if (o.type === "tool_execution_update") once("tool_execution_update", o, 900);
    if (o.type === "tool_execution_end") once("tool_execution_end", o, 1400);
    if (o.type === "turn_end") once("turn_end", o, 800);
    if (o.type === "agent_end") once("agent_end", o, 800);
    if (o.type === "notice" || o.type === "queue_update") once(o.type, o, 500);

    if (o.type === "prompt_result") {
      console.log(`\nPROMPT_RESULT phase=${phase}:`, JSON.stringify(o));
      if (phase === "tools") {
        phase = "abort";
        console.log("\n--- starting long prompt, will abort after 2.5s ---");
        child.stdin.write(JSON.stringify({ id: "p2", type: "prompt", message: "Count slowly from 1 to 200, one number per line." }) + "\n");
        setTimeout(() => {
          console.log(`[${Date.now() - t0}ms] sending abort`);
          child.stdin.write(JSON.stringify({ id: "a1", type: "abort" }) + "\n");
        }, 2500);
      } else {
        child.stdin.end();
        setTimeout(() => child.kill(), 800);
      }
    }
    if (o.type === "response" && o.command === "abort") console.log(`[${Date.now() - t0}ms] abort response:`, JSON.stringify(o));
  }
});

child.stderr.setEncoding("utf8");
child.stderr.on("data", (d) => console.log("[stderr]", d.slice(0, 300)));
child.on("exit", (c) => { console.log(`\n[exit ${c} at ${Date.now() - t0}ms]`); process.exit(0); });
setTimeout(() => { console.log("HARD TIMEOUT"); child.kill(); }, 180000);
