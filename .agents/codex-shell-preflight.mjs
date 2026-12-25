import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const routePrefix = "shell_environment_policy.set.";

// Read the merged account and project policy through config/read. No thread
// or inference turn is started, and the full config stays in this process.
async function readConfig(args) {
  const child = spawn(
    "codex",
    ["app-server", "--listen", "stdio://", ...args],
    {
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  const lines = createInterface({ input: child.stdout });
  let timeout;
  try {
    return await new Promise((resolve, reject) => {
      const unavailable = () =>
        reject(new Error("could not read effective Codex configuration"));
      const send = (request) =>
        child.stdin.write(`${JSON.stringify(request)}\n`);
      child.once("error", unavailable);
      child.stdin.once("error", unavailable);
      lines.once("close", unavailable);
      timeout = setTimeout(unavailable, 10000);
      lines.on("line", (line) => {
        let reply;
        try {
          reply = JSON.parse(line);
        } catch {
          unavailable();
          return;
        }
        if (reply?.id === 1) {
          if (!reply.result) {
            unavailable();
            return;
          }
          send({ method: "initialized" });
          send({
            id: 2,
            method: "config/read",
            params: { cwd: process.cwd() },
          });
        } else if (reply?.id === 2) {
          if (reply.result?.config) resolve(reply.result.config);
          else unavailable();
        }
      });
      send({
        id: 1,
        method: "initialize",
        params: {
          clientInfo: { name: "spacory_shell_preflight", version: "1.0.0" },
        },
      });
    });
  } finally {
    clearTimeout(timeout);
    lines.close();
    child.stdin.destroy();
    child.kill();
  }
}

function includesVariable(pattern, key) {
  // A positive match must be unambiguous. Exact variable names and the
  // simple shell glob operators cover the standard env allowlist patterns.
  if (!/^[A-Za-z0-9_*?]+$/.test(pattern)) return false;
  const glob = pattern.replaceAll("*", ".*").replaceAll("?", ".");
  return new RegExp(`^${glob}$`, "i").test(key);
}

function verifyRoute(config, args) {
  const policy = config.shell_environment_policy;
  if (!policy)
    throw new Error("missing the effective Codex shell environment policy");
  const includeOnly = policy.include_only ?? [];
  const includes = Object.entries(policy.filters ?? {})
    .filter(([, action]) => action === "include")
    .map(([pattern]) => pattern);
  const allowlists = [includeOnly, includes].filter((list) => list.length);
  for (const setting of args.filter((arg) => arg.startsWith(routePrefix))) {
    const separator = setting.indexOf("=");
    const key = setting.slice(routePrefix.length, separator);
    if (
      policy.set?.[key] !== JSON.parse(setting.slice(separator + 1)) ||
      allowlists.some(
        (patterns) =>
          !patterns.some((pattern) => includesVariable(pattern, key)),
      )
    ) {
      throw new Error(
        `Codex tool shells cannot inherit the required routing variable ${key}`,
      );
    }
  }
}

try {
  const args = process.argv.slice(2);
  verifyRoute(await readConfig(args), args);
} catch (error) {
  console.error(`error: invalid configuration: ${error.message}`);
  process.exitCode = 1;
}
