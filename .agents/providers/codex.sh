#!/usr/bin/env bash
# Codex loading adapter; CODEX_HOME is validated by engine.sh.
# Resolve against this adapter's checkout, never the caller's cwd. Legacy
# launch_agent callers may supply the existing /role-agent mode first line.
_prepare_codex_contract() {
  local role="${SPACORY_AGENT_ROLE:-}" mode="${SPACORY_AGENT_MODE:-}"
  local first command ignored name file text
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
    product:cycle|product:acceptance|product:clarify|product:triage) files=(product-agent) ;;
    engineer:implement|engineer:resolve|engineer:reconcile|engineer:clarify) files=(engineer-agent) ;;
    reviewer:review) files=(reviewer engineer-agent) ;;
    *) _spacory_config_error 'Codex requires an explicit valid role/mode or /role-agent mode prompt'; return 1 ;;
  esac
  files+=(spacory-conventions spacory-verify spacory-notify)
  _SPACORY_CODEX_CONTRACT="Canonical instructions for role=$role mode=$mode. Run exactly this mode. The contracts below are already loaded; references to these skills mean the included text."
  for name in "${files[@]}"; do
    file="$_SPACORY_ENGINE_DIR/instructions/$name.md"
    [ -f "$file" ] && [ -r "$file" ] && [ -s "$file" ] || { _spacory_config_error "missing, empty, or unreadable canonical contract: $name.md"; return 1; }
    text="$(cat "$file")" || { _spacory_config_error "cannot read canonical contract: $name.md"; return 1; }
    _SPACORY_CODEX_CONTRACT+=$'\n\n'"BEGIN .agents/instructions/$name.md"$'\n'"$text"$'\n'"END .agents/instructions/$name.md"
  done
  SPACORY_AGENT_RESULT_ROLE="$role"
  SPACORY_AGENT_RESULT_MODE="$mode"
}

_launch_codex() {
  local prompt="$1" shim="$2" mode="$3"

  # All role/shared text was resolved and validated before any CLI process.
  local full
  full="$(cat "$shim")"$'\n\n'"$_SPACORY_CODEX_CONTRACT"$'\n\n'"$prompt"

  # Both entry points take launch overrides on exec. Keep the current worktree
  # as the working directory even when the resumed thread used another one.
  local args=( exec )
  local resume="${SPACORY_AGENT_RESUME_ID:-}"
  [ "$SPACORY_AGENT_ROLE:$SPACORY_AGENT_MODE" = reviewer:review ] || resume=''
  if [ -n "$resume" ]; then
    args+=( -C "$PWD" )
  fi
  # The headless workflow uses shell commands for external operations. An MCP
  # server can proxy GitHub under any name, so unload every configured server.
  local servers name
  local cli_settings=( --disable apps --disable plugins )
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
  )" || { echo "error: invalid configuration: cannot inspect Codex MCP servers; check CODEX_HOME and config.toml, including default_permissions" >&2; return 1; }
  while IFS= read -r name; do
    [ -z "$name" ] || cli_settings+=( -c "mcp_servers.$name.enabled=false" )
  done <<<"$servers"
  local shell_overrides=( -c allow_login_shell=false )
  if [ -n "${SPACORY_GH_BIN:-}" ]; then
    # Carry the verified route through restricted inheritance. Inject only the
    # runner's Git helper config so unrelated Git overrides stay out of CLI args.
    local shell_settings setting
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
    shell_overrides+=( -c shell_environment_policy.experimental_use_profile=false )
    while IFS= read -r setting; do
      shell_overrides+=( -c "shell_environment_policy.set.$setting" )
    done <<<"$shell_settings"
  fi

  local profile permissions=( -c approval_policy=never )
  profile="$(CODEX_HOME="$CODEX_HOME" node "$_SPACORY_ENGINE_DIR/codex-shell-preflight.mjs" \
    "$mode" "${cli_settings[@]}" "${shell_overrides[@]}" "${permissions[@]}")" || return 1
  case "$mode" in
    bypassPermissions)
      permissions+=( --dangerously-bypass-approvals-and-sandbox ) ;;
    acceptEdits)
      if [ -n "$profile" ]; then
        # Explicit selection also replaces the permission profile saved in a
        # resumed thread. The preflight emits a TOML-quoted profile name.
        permissions+=( -c "default_permissions=$profile" )
      else
        permissions+=( --sandbox workspace-write -c sandbox_workspace_write.network_access=true )
      fi ;;
  esac

  if [ -n "$resume" ]; then
    args+=( "${permissions[@]}" resume "$resume" "$full" --all --skip-git-repo-check )
  else
    args+=( "$full" -C "$PWD" --skip-git-repo-check )
  fi
  args+=( "${cli_settings[@]}" "${shell_overrides[@]}" )
  [ -z "${SPACORY_AGENT_USAGE_LOG:-}" ] || args+=( --json )
  [ -z "${SPACORY_RESOLVED_MODEL:-}" ] || args+=( -m "$SPACORY_RESOLVED_MODEL" )
  [ -n "$resume" ] || args+=( "${permissions[@]}" )

  CODEX_HOME="$CODEX_HOME" exec codex "${args[@]}"
}
