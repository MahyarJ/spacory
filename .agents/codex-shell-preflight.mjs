import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const routePrefix = "shell_environment_policy.set.";

// Keep the merged config in this process. A native profile check starts an
// ephemeral thread to let Codex validate the policy without an inference turn.
async function preflight(mode, args) {
  const child = spawn(
    "codex",
    ["app-server", "--listen", "stdio://", ...args],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  const lines = createInterface({ input: child.stdout });
  let timeout;
  let id = 0;
  let pending;
  const unavailable = () =>
    pending?.reject(
      new Error(
        "cannot read Codex configuration; check CODEX_HOME, config.toml and default_permissions with the installed Codex CLI",
      ),
    );
  const send = (request) => child.stdin.write(`${JSON.stringify(request)}\n`);
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      pending = { resolve, reject, method };
      send({ id: ++id, method, params });
    });
  child.once("error", unavailable);
  child.stdin.once("error", unavailable);
  lines.once("close", unavailable);
  lines.on("line", (line) => {
    try {
      const reply = JSON.parse(line);
      if (reply.id !== id) return;
      if (reply.result) pending.resolve(reply.result);
      else if (pending.method === "thread/start") {
        pending.reject(
          new Error(
            "Codex rejected the selected default_permissions profile with approval_policy=never; check the profile and managed requirements",
          ),
        );
      } else unavailable();
    } catch {
      unavailable();
    }
  });
  timeout = setTimeout(unavailable, 10000);
  try {
    await request("initialize", {
      capabilities: { experimentalApi: true },
      clientInfo: { name: "spacory_shell_preflight", version: "1.0.0" },
    });
    send({ method: "initialized" });
    const cwd = process.cwd();
    const { config } = await request("config/read", { cwd });
    if (!config) throw new Error("Codex config/read returned no configuration");
    verifyRoute(config, args);

    const { requirements } = await request("configRequirements/read", {});
    const approvalPolicies = requirements?.allowedApprovalPolicies;
    if (approvalPolicies && !approvalPolicies.includes("never")) {
      throw new Error(
        "managed Codex requirements must allow approval_policy=never for headless runs",
      );
    }

    const profile =
      config.default_permissions ?? requirements?.defaultPermissions;
    if (profile == null && !requirements?.allowedPermissionProfiles) {
      const sandboxModes = requirements?.allowedSandboxModes;
      const sandbox =
        mode === "acceptEdits" ? "workspace-write" : "danger-full-access";
      if (sandboxModes && !sandboxModes.includes(sandbox)) {
        throw new Error(
          `managed Codex requirements prohibit the requested legacy sandbox mode ${sandbox}`,
        );
      }
      return;
    }
    if (
      mode === "bypassPermissions" ||
      config.sandbox_mode != null ||
      config.sandbox_workspace_write != null
    ) {
      throw new Error(
        "use acceptEdits and remove legacy sandbox_mode and sandbox_workspace_write settings when selecting a Codex default_permissions profile",
      );
    }
    const result = await request("thread/start", {
      cwd,
      ephemeral: true,
      permissions: profile ?? undefined,
      approvalPolicy: "never",
    });
    if (
      !result.activePermissionProfile?.id ||
      (profile != null && result.activePermissionProfile.id !== profile) ||
      result.approvalPolicy !== "never" ||
      result.sandbox?.type !== "workspaceWrite" ||
      result.sandbox.networkAccess !== true
    ) {
      throw new Error(
        "select a Codex default_permissions profile with restricted workspace writes, network access, and approval_policy=never",
      );
    }
    return result.activePermissionProfile.id;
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
  const settings = args.filter((arg) => arg.startsWith(routePrefix));
  if (!settings.length) return;
  const policy = config.shell_environment_policy;
  if (!policy)
    throw new Error("missing the effective Codex shell environment policy");
  const includeOnly = policy.include_only ?? [];
  const includes = Object.entries(policy.filters ?? {})
    .filter(([, action]) => action === "include")
    .map(([pattern]) => pattern);
  const allowlists = [includeOnly, includes].filter((list) => list.length);
  for (const setting of settings) {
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
  const [mode, ...args] = process.argv.slice(2);
  const profile = await preflight(mode, args);
  if (profile !== undefined) console.log(JSON.stringify(profile));
} catch (error) {
  console.error(`error: invalid configuration: ${error.message}`);
  process.exitCode = 1;
}
