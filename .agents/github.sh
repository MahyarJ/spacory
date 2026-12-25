#!/usr/bin/env bash
# The dispatcher and its providers use the same local GitHub CLI credentials.

spacory_github_repo() {
  local url="${1%/}"
  local pattern='^https://github\.com/([a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+)$'
  url="${url%.git}"
  [[ "$url" =~ $pattern ]] || return 1
  printf '%s\n' "${BASH_REMATCH[1]}" | tr '[:upper:]' '[:lower:]'
}

# Worktrees and independent dispatcher launches share the checkout's Git
# directory. Publish a complete record atomically so concurrent first starts
# cannot choose different actors.
bind_spacory_github_actor() {
  local repo_root="$1" repo="$2" actor="$3" scripts="$4" common_dir state temp saved_actor
  common_dir="$(git -C "$repo_root" rev-parse --path-format=absolute --git-common-dir)" || return 1
  [ -d "$common_dir" ] || return 1
  state="$common_dir/spacory-orchestration/$repo.actor"
  if [ ! -f "$state" ]; then
    (cd "$repo_root" && node "$scripts/pr-state.mjs" check-actor "$actor") || return 1
    mkdir -p "${state%/*}" || return 1
    temp="$(mktemp "${state%/*}/.actor.XXXXXX")" || return 1
    if printf '%s\n' "$actor" >"$temp"; then
      ln "$temp" "$state" 2>/dev/null || true
    fi
    rm -f "$temp" || return 1
  fi
  if ! saved_actor="$(cat "$state" 2>/dev/null)"; then
    echo "error: could not read the orchestration GitHub account record" >&2
    return 1
  fi
  if [ "$actor" != "$saved_actor" ]; then
    echo "error: GitHub account differs from this deployment. Select its original saved login with SPACORY_GITHUB_LOGIN." >&2
    return 1
  fi
}

require_spacory_github() {
  local repo_root="$1" fetch_url push_url repo login identity verified actor permission
  local shim_dir shim gh_bin git_helper quote_escape
  export GH_HOST=github.com GH_PROMPT_DISABLED=1
  unset GH_TOKEN GITHUB_TOKEN

  fetch_url="$(git -C "$repo_root" remote get-url --all origin 2>/dev/null)" || fetch_url=''
  push_url="$(git -C "$repo_root" remote get-url --push --all origin 2>/dev/null)" || push_url=''
  if ! repo="$(spacory_github_repo "$fetch_url")" ||
     [ "$repo" != "$(spacory_github_repo "$push_url")" ]; then
    echo "error: origin fetch and push must point to the same GitHub HTTPS repository" >&2
    return 1
  fi
  if [ "$repo" != "${SPACORY_GH_REPO:-$repo}" ]; then
    echo "error: origin changed during the orchestration run" >&2
    return 1
  fi
  export GH_REPO="$repo"

  shim_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/bin" && pwd)" || return 1
  shim="$shim_dir/gh"
  gh_bin="${SPACORY_GH_BIN:-}"
  if [ -z "$gh_bin" ]; then
    gh_bin="$(type -P gh)" || { echo "error: install the GitHub CLI (gh)" >&2; return 1; }
    case "$gh_bin" in /*) ;; *) gh_bin="$PWD/$gh_bin" ;; esac
  fi
  if [ "$gh_bin" = "$shim" ] || [ ! -x "$gh_bin" ]; then
    echo "error: could not locate the installed GitHub CLI" >&2
    return 1
  fi

  # Resolve the deployment account once. Child runners inherit the verified
  # account even if the CLI's active login changes during a handoff.
  login="${SPACORY_GH_LOGIN:-${SPACORY_GITHUB_LOGIN:-}}"
  if [ -z "$login" ]; then
    if ! login="$("$gh_bin" api user --jq .login)" || [ -z "$login" ]; then
      echo "error: sign in to github.com with gh" >&2
      return 1
    fi
  fi
  identity="$(SPACORY_GH_BIN="$gh_bin" SPACORY_GH_LOGIN="$login" "$shim" api user --jq '.login + " " + (.id | tostring)')" || return 1
  read -r verified actor <<<"$identity"
  if [ "$verified" != "$login" ] || ! [[ "$actor" =~ ^[1-9][0-9]*$ ]]; then
    echo "error: could not verify the selected GitHub CLI login" >&2
    return 1
  fi
  permission="$(SPACORY_GH_BIN="$gh_bin" SPACORY_GH_LOGIN="$login" "$shim" repo view "$repo" --json viewerPermission --jq .viewerPermission)" || return 1
  case "$permission" in
    WRITE|MAINTAIN|ADMIN) ;;
    *) echo "error: the selected GitHub account needs write access to origin" >&2; return 1 ;;
  esac
  SPACORY_GH_BIN="$gh_bin" SPACORY_GH_LOGIN="$login" PATH="$shim_dir:$PATH" \
    bind_spacory_github_actor "$repo_root" "$repo" "$actor" "${shim_dir%/bin}" || return 1
  export SPACORY_GH_BIN="$gh_bin" SPACORY_GH_LOGIN="$login" SPACORY_GH_REPO="$repo"
  case "$PATH:" in "$shim_dir:"*) ;; *) export PATH="$shim_dir:$PATH" ;; esac

  # Reset other helpers and put the absolute shim path in Git's shell command.
  # Quote once for the helper's shell and again for Git's config parameters.
  quote_escape="'\\''"
  git_helper="!'${shim//\'/$quote_escape}' auth git-credential"
  export SPACORY_GIT_HELPER_CONFIG="'credential.https://github.com.helper'='' 'credential.https://github.com.helper'='${git_helper//\'/$quote_escape}'"
  export GIT_CONFIG_PARAMETERS="${GIT_CONFIG_PARAMETERS:+$GIT_CONFIG_PARAMETERS }$SPACORY_GIT_HELPER_CONFIG"
  export GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=false
}

prepare_spacory_review_revision() {
  local repo_root="$1" pr="$2" head base refs expected_head="${SPACORY_AGENT_HEAD:-}"
  base="${SPACORY_AGENT_BASE:-}"
  if [ -z "$base" ] || [ -z "$expected_head" ]; then
    refs="$(gh pr view "$pr" --json headRefOid,baseRefOid --jq '.headRefOid + " " + .baseRefOid')" || return 1
    read -r head base <<<"$refs"
    expected_head="${expected_head:-$head}"
  fi

  git -C "$repo_root" fetch --quiet origin "refs/pull/$pr/head" || return 1
  head="$(git -C "$repo_root" rev-parse --verify 'FETCH_HEAD^{commit}')" || return 1
  if [ "$head" != "$expected_head" ]; then
    echo "error: PR #$pr moved before review; re-evaluate the current head" >&2
    return 1
  fi
  if ! git -C "$repo_root" cat-file -e "$base^{commit}" 2>/dev/null; then
    git -C "$repo_root" fetch --quiet origin "$base" || return 1
  fi
  export SPACORY_AGENT_HEAD="$head" SPACORY_AGENT_BASE="$base"
}
