#!/usr/bin/env bash
# The dispatcher and its providers use the same local GitHub CLI credentials.

require_spacory_github() {
  local repo_root="$1" fetch_url push_url login permission shim_dir shim gh_bin git_helper quote_escape
  export GH_HOST=github.com GH_REPO=spacory/spacory GH_PROMPT_DISABLED=1
  unset GH_TOKEN GITHUB_TOKEN

  shim_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/bin" && pwd)" || return 1
  gh_bin="$(type -P gh)" || { echo "error: install the GitHub CLI (gh)" >&2; return 1; }
  shim="$shim_dir/gh"
  if [ "$gh_bin" != "$shim" ]; then
    case "$gh_bin" in /*) ;; *) gh_bin="$PWD/$gh_bin" ;; esac
    export SPACORY_GH_BIN="$gh_bin" PATH="$shim_dir:$PATH"
  fi
  fetch_url="$(git -C "$repo_root" remote get-url --all origin 2>/dev/null)" || fetch_url=''
  push_url="$(git -C "$repo_root" remote get-url --push --all origin 2>/dev/null)" || push_url=''
  if [ "${fetch_url%.git}" != "https://$GH_HOST/$GH_REPO" ] ||
     [ "${push_url%.git}" != "https://$GH_HOST/$GH_REPO" ]; then
    echo "error: origin fetch and push must both use https://$GH_HOST/$GH_REPO.git" >&2
    return 1
  fi

  if ! login="$(gh api user --jq .login)" || [ "$login" != MahyarJ ]; then
    echo "error: sign in to github.com with gh as MahyarJ (verified: ${login:-unavailable})" >&2
    return 1
  fi
  permission="$(gh repo view "$GH_REPO" --json viewerPermission --jq .viewerPermission)" || return 1
  case "$permission" in
    WRITE|MAINTAIN|ADMIN) ;;
    *) echo "error: MahyarJ needs write access to $GH_REPO" >&2; return 1 ;;
  esac

  # Reset other helpers and put the absolute shim path in Git's shell command.
  # Quote once for the helper's shell and again for Git's config parameters.
  quote_escape="'\\''"
  git_helper="!'${shim//\'/$quote_escape}' auth git-credential"
  export GIT_CONFIG_PARAMETERS="${GIT_CONFIG_PARAMETERS:+$GIT_CONFIG_PARAMETERS }'credential.https://github.com.helper'='' 'credential.https://github.com.helper'='${git_helper//\'/$quote_escape}'"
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
