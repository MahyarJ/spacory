#!/usr/bin/env bash
# Codex loading adapter; CODEX_HOME is validated by engine.sh.
# Resolve against this adapter's checkout, never the caller's cwd. Legacy
# launch_agent callers may supply the existing /role-agent mode first line.
_prepare_codex_contract() {
  local role="${SPACORY_AGENT_ROLE:-}" mode="${SPACORY_AGENT_MODE:-}"
  local first command ignored file source text
  local files=()
  if [ -z "$role" ]; then
    first="${1%%$'\n'*}"
    read -r command mode ignored <<< "$first"
    case "$command:$mode" in
      /product-agent:*) role=product ;;
      /engineer-agent:review) role=reviewer ;;
      /engineer-agent:*) role=engineer ;;
    esac
  fi
  case "$role:$mode" in
    product:cycle|product:acceptance|product:clarify|product:triage) files=(skills/product-agent/SKILL.md) ;;
    engineer:implement|engineer:resolve|engineer:reconcile|engineer:clarify) files=(skills/engineer-agent/SKILL.md) ;;
    reviewer:review) files=(instructions/reviewer.md skills/engineer-agent/SKILL.md) ;;
    *) _spacory_config_error 'Codex requires an explicit valid role/mode or /role-agent mode prompt'; return 1 ;;
  esac
  files+=(
    skills/spacory-conventions/SKILL.md
    skills/spacory-verify/SKILL.md
    skills/spacory-notify/SKILL.md
  )
  _SPACORY_CODEX_CONTRACT="Canonical instructions for role=$role mode=$mode. Run exactly this mode. The contracts below are already loaded; references to these skills mean the included text."
  for file in "${files[@]}"; do
    source="$_SPACORY_ENGINE_DIR/$file"
    [ -f "$source" ] && [ -r "$source" ] && [ -s "$source" ] || { _spacory_config_error "missing, empty, or unreadable canonical contract: .agents/$file"; return 1; }
    text="$(cat "$source")" || { _spacory_config_error "cannot read canonical contract: .agents/$file"; return 1; }
    _SPACORY_CODEX_CONTRACT+=$'\n\n'"BEGIN .agents/$file"$'\n'"$text"$'\n'"END .agents/$file"
  done
  SPACORY_AGENT_RESULT_ROLE="$role"
  SPACORY_AGENT_RESULT_MODE="$mode"
}

_launch_codex() {
  local prompt="$1" shim="$2" mode="$3"

  # All role/shared text was resolved and validated before any CLI process.
  local full
  full="$(cat "$shim")"$'\n\n'"$_SPACORY_CODEX_CONTRACT"$'\n\n'"$prompt"

  local args resume="${SPACORY_AGENT_RESUME_ID:-}"
  [ "$SPACORY_AGENT_ROLE:$SPACORY_AGENT_MODE" = reviewer:review ] || resume=''
  if [ -n "$resume" ]; then
    # --sandbox belongs to exec, while resume uses the current directory.
    args=( exec )
    [ "$mode" != acceptEdits ] || args+=( --sandbox workspace-write )
    args+=( resume "$resume" "$full" --all --skip-git-repo-check )
  else
    args=( exec "$full" -C "$PWD" --skip-git-repo-check )
  fi
  # The headless workflow uses shell commands for external operations. An MCP
  # server can proxy GitHub under any name, so unload every configured server.
  local servers name
  args+=( --disable apps --disable plugins )
  servers="$(
    set -o pipefail
    CODEX_HOME="$CODEX_HOME" codex mcp list --json --disable apps --disable plugins |
      node -e '
        try {
          const servers = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
          if (!Array.isArray(servers)) process.exit(1);
          for (const { name, enabled } of servers) {
            if (typeof name !== "string" || !/^[a-zA-Z0-9_-]+$/.test(name) ||
                typeof enabled !== "boolean") process.exit(1);
            if (enabled) console.log(name);
          }
        } catch { process.exit(1); }
      '
  )" || { echo "error: invalid configuration: cannot inspect Codex MCP servers" >&2; return 1; }
  while IFS= read -r name; do
    [ -z "$name" ] || args+=( -c "mcp_servers.$name.enabled=false" )
  done <<<"$servers"
  if [ -n "${SPACORY_GH_BIN:-}" ]; then
    # Carry the verified route through restricted inheritance. Inject only the
    # runner's Git helper config so unrelated Git overrides stay out of CLI args.
    local shell_settings setting shell_overrides=()
    shell_settings="$(GIT_CONFIG_PARAMETERS="$SPACORY_GIT_HELPER_CONFIG" node -e '
      const route = [
        "PATH", "HOME", "XDG_CONFIG_HOME", "GH_CONFIG_DIR",
        "GH_HOST", "GH_REPO", "GH_PROMPT_DISABLED", "SPACORY_GH_BIN", "SPACORY_GH_LOGIN",
        "GIT_CONFIG_PARAMETERS", "GIT_TERMINAL_PROMPT", "GIT_ASKPASS",
      ];
      for (const key of route) {
        const value = process.env[key];
        if (value !== undefined) console.log(key + "=" + JSON.stringify(value));
      }
    ')" || return 1
    shell_overrides+=( -c allow_login_shell=false -c shell_environment_policy.experimental_use_profile=false )
    while IFS= read -r setting; do
      shell_overrides+=( -c "shell_environment_policy.set.$setting" )
    done <<<"$shell_settings"
    CODEX_HOME="$CODEX_HOME" node "$_SPACORY_ENGINE_DIR/codex-shell-preflight.mjs" \
      --disable apps --disable plugins "${shell_overrides[@]}" || return 1
    args+=( "${shell_overrides[@]}" )
  else
    args+=( -c allow_login_shell=false )
  fi
  [ -z "${SPACORY_AGENT_USAGE_LOG:-}" ] || args+=( --json )
  [ -n "${SPACORY_RESOLVED_MODEL:-}" ] && args+=( -m "$SPACORY_RESOLVED_MODEL" )

  # Map the Claude permission vocabulary onto Codex sandbox/approval flags. Both
  # agents need to write the workspace AND reach the network (gh + the Telegram
  # curl in notify.sh), and must never stall on a prompt in a headless run.
  case "$mode" in
    bypassPermissions)
      args+=( --dangerously-bypass-approvals-and-sandbox ) ;;
    acceptEdits)
      [ -n "$resume" ] || args+=( --sandbox workspace-write )
      args+=( -c approval_policy="never"
              -c sandbox_workspace_write.network_access=true ) ;;
  esac

  CODEX_HOME="$CODEX_HOME" exec codex "${args[@]}"
}
