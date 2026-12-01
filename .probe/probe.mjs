import { spawn } from "node:child_process";
import path from "node:path";

const bat = "D:\\Users\\micael.leal\\Desktop\\Docs\\joaq\\omp.bat";

// Run the configured .bat through cmd.exe exactly as the app will.
const child = spawn("cmd.exe", ["/C", bat, "--mode", "rpc", "--no-tools", "--no-session"], {
  cwd: process.cwd(),
  stdio: ["pipe", "pipe", "pipe"],
  windowsVerbatimArguments: false,
});

const t0 = Date.now();
let buf = "";
const seen = new Set();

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
      console.log(`[${Date.now() - t0}ms] NON-JSON: ${line.slice(0, 200)}`);
      continue;
    }
    const a = obj.assistantMessageEvent;
    if (obj.type === "message_update" && a) {
      const k = `mu:${a.type}:${a.contentIndex ?? ""}`;
      if (!seen.has(k)) {
        seen.add(k);
        console.log(`[${Date.now() - t0}ms] message_update.${a.type} idx=${a.contentIndex}`);
        console.log("   SAMPLE:", JSON.stringify(a).slice(0, 400));
      }
      if (a.type === "text_delta") process.stdout.write(a.delta ?? "");
      continue;
    }
    console.log(`[${Date.now() - t0}ms] ${obj.type}${obj.command ? "." + obj.command : ""} ${obj.success === false ? "FAILED " + obj.error : ""}`);
    if (obj.type === "ready") {
      child.stdin.write(JSON.stringify({ id: "p1", type: "prompt", message: "Reply with exactly: pong" }) + "\n");
    }
    if (obj.type !== "message_update" && obj.type !== "message_start" && obj.type !== "message_end") {
      const s = JSON.stringify(obj);
      console.log("   FULL:", s.length > 700 ? s.slice(0, 700) + "..." : s);
    }
  }
});

child.stderr.setEncoding("utf8");
child.stderr.on("data", (d) => console.log(`[stderr ${Date.now() - t0}ms] ${d.slice(0, 300)}`));

child.on("exit", (code) => {
  console.log(`\n[exit ${code} at ${Date.now() - t0}ms]`);
  process.exit(0);
});

setTimeout(() => {
  console.log("\n[timeout 150s -> send abort then close stdin]");
  child.stdin.write(JSON.stringify({ id: "a1", type: "abort" }) + "\n");
  setTimeout(() => child.stdin.end(), 3000);
}, 150000);
