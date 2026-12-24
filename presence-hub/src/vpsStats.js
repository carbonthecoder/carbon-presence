import { execSync } from "node:child_process";
import fs from "node:fs";

let prevCpu = null;

function readCpuPct() {
  try {
    if (!fs.existsSync("/proc/stat")) return null;
    const firstLine = fs.readFileSync("/proc/stat", "utf8").split("\n")[0];
    const parts = firstLine.trim().split(/\s+/).slice(1).map(Number);
    const idle = (parts[3] || 0) + (parts[4] || 0);
    const total = parts.reduce((s, n) => s + (Number.isFinite(n) ? n : 0), 0);
    if (!prevCpu) {
      prevCpu = { idle, total };
      return null;
    }
    const dIdle = idle - prevCpu.idle;
    const dTotal = total - prevCpu.total;
    prevCpu = { idle, total };
    if (dTotal <= 0) return null;
    return `${Math.max(1, Math.min(99, Math.round(((dTotal - dIdle) / dTotal) * 100)))}%`;
  } catch {
    return null;
  }
}

function readRamPct() {
  try {
    if (!fs.existsSync("/proc/meminfo")) return null;
    const txt = fs.readFileSync("/proc/meminfo", "utf8");
    const getVal = (k) => {
      const m = txt.match(new RegExp(`^${k}:\\s+(\\d+)`, "m"));
      return m ? Number(m[1]) : 0;
    };
    const total = getVal("MemTotal");
    const avail = getVal("MemAvailable");
    if (!total) return null;
    return `${Math.round(((total - avail) / total) * 100)}%`;
  } catch {
    return null;
  }
}

function readUptime() {
  try {
    if (!fs.existsSync("/proc/uptime")) return null;
    const secs = Math.floor(Number(fs.readFileSync("/proc/uptime", "utf8").split(/\s+/)[0] || 0));
    const days = Math.floor(secs / 86400);
    const hours = Math.floor((secs % 86400) / 3600);
    const mins = Math.floor((secs % 3600) / 60);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
  } catch {
    return null;
  }
}

let cachedDisk = null;
let cachedDiskAt = 0;

function readDiskPct() {
  const now = Date.now();
  if (cachedDisk && now - cachedDiskAt < 60000) return cachedDisk;
  try {
    if (process.platform === "win32") return null;
    const out = execSync("df -P / | awk 'NR==2 {print $5}'", { encoding: "utf8", timeout: 1000 }).trim();
    if (out) {
      cachedDisk = out;
      cachedDiskAt = now;
      return out;
    }
  } catch {}
  return cachedDisk;
}

export function getVpsTelemetry() {
  return {
    cpu: readCpuPct() || "—",
    ram: readRamPct() || "—",
    storage: readDiskPct() || "—",
    uptime: readUptime() || "—",
    hosted_git: "git.carbon.is-a.dev",
    last_updated: new Date().toISOString(),
  };
}
