import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const prefix = "<!-- spacory-dispatch ";
const actions = new Set([
  "review",
  "acceptance",
  "resolve",
  "reconcile",
  "clarify",
  "conditional-clarify",
  "clarification-blocked",
  "clarified",
]);
const stages = new Set([
  "agent:blocked",
  "agent:clarify",
  "agent:clarifying",
  "agent:conflict",
  "agent:reconciling",
  "agent:changes",
  "agent:resolving",
  "agent:review",
  "agent:reviewing",
  "agent:accepted",
]);
const sha = /^[0-9a-f]{40}$/;
const requestId = /^(?:comment|inline)-[0-9]+$/;
const maintainer = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const clarificationRoles = new Set(["engineer", "product", "both"]);

function gh(...args) {
  return execFileSync("gh", args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function recordFrom(body) {
  if (!body.startsWith(prefix) || !body.endsWith(" -->")) return;
  try {
    const record = JSON.parse(body.slice(prefix.length, -4));
    if (
      actions.has(record.action) &&
      sha.test(record.head) &&
      Array.isArray(record.requests) &&
      record.requests.every((id) => requestId.test(id)) &&
      (record.role === undefined || clarificationRoles.has(record.role))
    )
      return record;
  } catch {
    // An incomplete marker is not a checkpoint.
  }
}

function verdictFrom(body) {
  const heading = body.split("\n", 1)[0];
  const role = /\*\*Engineer review\*\*/.test(heading)
    ? "review"
    : /\*\*Product acceptance\*\*/.test(heading)
      ? "acceptance"
      : null;
  if (!role) return;
  const head = body.match(/^\*\*Head:\*\* ([a-f0-9]{40})[ \t]*$/m)?.[1];
  const result = body
    .match(
      /^\*\*Verdict:\*\* (accepted pending non-code fix(?:es)?|approve pending non-code fix(?:es)?|changes requested|accepted|approve)(?=[ \t]*(?:[—–:-]|\.?[ \t]*$))/im,
    )?.[1]
    .toLowerCase();
  if (!head || !result) return;
  const clarify =
    body.match(/^\*\*Clarify:\*\* (engineer|product|both)[ \t]*$/m)?.[1] ??
    "both";
  return {
    role,
    head,
    clarify,
    verdict: result.includes("pending")
      ? "defer"
      : result === "changes requested"
        ? "changes"
        : "pass",
  };
}

function clarificationRequest(comment, inline, command) {
  if (!maintainer.has(comment.author_association)) return;
  if (command) return command[1] ?? "both";
  const body = comment.body ?? "";
  // Inline replies and agent runs use the same GitHub account as a maintainer.
  // Inline requests use an explicit command; ordinary PR comments use the label.
  if (inline || body.startsWith(prefix) || !body.trim()) return;
  if (/^\s*\S*\s*\*\*(?:Engineer|Product)\b/.test(body)) return;
  return "both";
}

function combinedRole(roles) {
  const unique = new Set(roles);
  return unique.size > 1 ? "both" : ([...unique][0] ?? "");
}

function reviewRequestedAfterBlock(timeline, clarification) {
  const lastLabeled = (name) =>
    timeline.findLastIndex(
      (entry) => entry.event === "labeled" && entry.label?.name === name,
    );
  const blocked = lastLabeled("agent:blocked");
  if (blocked < 0 || lastLabeled("agent:review") <= blocked) return false;
  const checkpoint = timeline.findIndex(
    (entry) =>
      entry.event === "commented" && entry.id === clarification.commentId,
  );
  // Timeline position distinguishes a fresh label from an earlier one even
  // when GitHub recorded the checkpoint and the label in the same second.
  return checkpoint >= 0
    ? checkpoint < blocked
    : (timeline[blocked].created_at ?? "") > clarification.createdAt;
}

function readPrState(pr, comments, inlineComments, actor, labelHistory = []) {
  const result = {};
  const started = {};
  const handled = new Set();
  let previous;
  let lastProgress = "";
  let lastChanges;
  let clarifyReplies = new Set();
  for (const comment of comments) {
    if (String(comment.user?.id) !== actor) continue;
    const record = recordFrom(comment.body ?? "");
    if (record) {
      if (record.action === "clarification-blocked") {
        if (started.clarify) started.clarify.blocked = true;
        continue;
      }
      const action =
        record.action === "conditional-clarify" ? "clarify" : record.action;
      started[action] = {
        ...record,
        commentId: comment.id,
        createdAt: comment.created_at,
      };
      delete result[action];
      if (action === "review") {
        delete result.acceptance;
        delete started.acceptance;
        delete started.clarify;
        delete started.clarified;
      }
      if (action === "clarify") clarifyReplies = new Set();
      if (action === "clarified") {
        for (const id of record.requests) handled.add(id);
        previous = undefined;
        lastChanges = undefined;
        delete result.review;
        delete result.acceptance;
        delete started.review;
        delete started.acceptance;
        delete started.clarify;
      }
      // Clarification marks its own comment IDs handled. Preserve other requests
      // posted before the batch finished until the next review starts.
      if (action !== "clarify" && action !== "clarified")
        lastProgress = comment.created_at;
      continue;
    }
    if (started.clarify) {
      const reply = (comment.body ?? "")
        .split("\n", 1)[0]
        .match(/\*\*(Engineer|Product) clarification\*\*/)?.[1];
      if (reply) clarifyReplies.add(reply.toLowerCase());
    }
    const verdict = verdictFrom(comment.body ?? "");
    if (!verdict || started[verdict.role]?.head !== verdict.head) continue;
    result[verdict.role] = { ...verdict, id: comment.id };
    if (verdict.verdict === "changes")
      lastChanges = { ...verdict, checkpoint: started[verdict.role] };
    if (verdict.role === "review") previous = result.review;
  }
  const requests = new Map();
  const matching = (role) =>
    result[role]?.head === pr.headRefOid ? result[role] : undefined;
  const engineer = matching("review");
  const product = matching("acceptance");
  const deferred = [engineer, product].find(
    (review) => review?.verdict === "defer",
  );
  if (deferred) {
    requests.set(`comment-${deferred.id}`, deferred.clarify);
  } else {
    for (const [list, kind] of [
      [comments, "comment"],
      [inlineComments, "inline"],
    ]) {
      for (const comment of list) {
        const id = `${kind}-${comment.id}`;
        if (handled.has(id)) continue;
        const command = (comment.body ?? "").match(
          /^\/agent clarify(?:[ \t]+(engineer|product|both))?[ \t]*$/m,
        );
        if (
          !command &&
          comment.created_at < lastProgress &&
          !started.clarify?.requests.includes(id)
        )
          continue;
        const role = clarificationRequest(comment, kind === "inline", command);
        if (!role) continue;
        requests.set(id, role);
      }
    }
  }
  const labels = pipelineLabels(pr);
  // Outgoing and incoming labels can coexist if a process died during a swap.
  // Use the most recently applied active label to recover the intended stage.
  const active = labels.includes("agent:blocked")
    ? "agent:blocked"
    : (labelHistory.findLast(
        (entry) =>
          entry.event === "labeled" && labels.includes(entry.label?.name),
      )?.label.name ?? labels[0]);
  const stage = active?.slice(6) ?? "";
  const conditionalClarifyHead =
    started.clarify?.action === "conditional-clarify"
      ? started.clarify.head
      : "";
  const conditionalExpired =
    conditionalClarifyHead !== "" && conditionalClarifyHead !== pr.headRefOid;
  const reviewOverridesClarification =
    stage === "review" &&
    started.clarify &&
    (started.clarify.blocked ||
      reviewRequestedAfterBlock(labelHistory, started.clarify));
  const activeClarification =
    conditionalExpired || reviewOverridesClarification
      ? undefined
      : started.clarify;
  const activeRequests = activeClarification?.requests ?? [];
  const activeRole =
    activeClarification?.role ??
    combinedRole(activeRequests.map((id) => requests.get(id) ?? "both"));
  for (const id of activeRequests) requests.delete(id);
  const state = {
    stage,
    head: pr.headRefOid,
    base: pr.baseRefOid,
    eligible: pr.state === "OPEN" && !pr.isDraft && !pr.isCrossRepository,
    engineer: engineer?.verdict ?? "none",
    product: product?.verdict ?? "none",
    engineerId: engineer?.id ?? "",
    previousHead: previous?.head ?? "",
    previousId: previous?.id ?? "",
    changeHead: lastChanges?.head ?? "",
    resolveHead: started.resolve?.head ?? "",
    reconcileHead: started.reconcile?.head ?? "",
    clarifyRole: combinedRole(requests.values()),
    requests: [...requests.keys()].join(","),
    clarifyEnded:
      !reviewOverridesClarification &&
      (Boolean(started.clarified && !started.clarify) || conditionalExpired),
    activeClarification: activeRequests.join(","),
    activeClarifyRole: activeRole,
    clarifyReplies: [...clarifyReplies].join(","),
    extraLabels: labels.filter((label) => label !== active).join(","),
    conditionalClarifyHead,
  };
  return {
    state,
    checkpoint: checkpointForRecovery(
      state,
      started,
      lastChanges,
      activeClarification,
      comments,
    ),
  };
}

export function prState(pr, comments, inlineComments, actor, labelHistory) {
  return readPrState(pr, comments, inlineComments, actor, labelHistory).state;
}

// Select the evidence the dispatcher can still use at the live stage.
function checkpointForRecovery(
  state,
  started,
  lastChanges,
  activeClarification,
  comments,
) {
  switch (state.stage) {
    case "review":
    case "clarify":
      if (activeClarification?.requests.length) return activeClarification;
      if (state.stage === "review" && state.clarifyEnded && state.requests)
        return state.conditionalClarifyHead
          ? started.clarify
          : started.clarified;
      return undefined;
    case "clarifying":
      return activeClarification ?? started.clarified ?? started.clarify;
    case "resolving":
      // A completed push moves the head before its in-flight label is replaced.
      return started.resolve;
    case "reconciling":
      return started.reconcile;
    case "changes":
      return lastChanges?.checkpoint;
    case "reviewing":
    case "accepted": {
      if (state.stage === "reviewing" && activeClarification?.requests.length)
        return activeClarification;
      const current = [started.review, started.acceptance].filter(
        (checkpoint) => checkpoint?.head === state.head,
      );
      const latest = comments.findLast((comment) =>
        current.some((checkpoint) => checkpoint.commentId === comment.id),
      );
      return current.find((checkpoint) => checkpoint.commentId === latest?.id);
    }
  }
}

function pipelineLabels(pr) {
  return pr.labels.map(({ name }) => name).filter((name) => stages.has(name));
}

function paginated(endpoint) {
  return JSON.parse(gh("api", endpoint, "--paginate", "--slurp")).flat();
}

function loadRecoveryState(pr, number, comments, actor, evidence = {}) {
  const timeline = () => {
    evidence.timeline ??= paginated(
      `repos/:owner/:repo/issues/${number}/timeline`,
    );
    return evidence.timeline;
  };
  const hasOverlappingLabels = pipelineLabels(pr).length > 1;
  let labelHistory = hasOverlappingLabels ? timeline() : [];
  let recovery = readPrState(pr, comments, [], actor, labelHistory);
  if (
    !hasOverlappingLabels &&
    recovery.state.stage === "review" &&
    (recovery.state.activeClarification ||
      recovery.state.conditionalClarifyHead)
  ) {
    labelHistory = timeline();
    recovery = readPrState(pr, comments, [], actor, labelHistory);
  }
  const { state } = recovery;
  if (
    state.stage === "clarify" ||
    state.stage === "clarifying" ||
    (state.stage === "review" &&
      (state.clarifyEnded || state.activeClarification)) ||
    (state.stage === "reviewing" && state.activeClarification)
  ) {
    evidence.inline ??= paginated(
      `repos/:owner/:repo/pulls/${number}/comments`,
    );
    if (evidence.inline.length)
      recovery = readPrState(
        pr,
        comments,
        evidence.inline,
        actor,
        labelHistory,
      );
  }
  return recovery;
}

function checkExistingActor(actor) {
  const prs = paginated("repos/:owner/:repo/pulls?state=open&per_page=100");
  for (const pr of prs) {
    const labels = pipelineLabels(pr);
    if (
      labels.length === 0 ||
      labels.includes("agent:blocked") ||
      pr.head?.repo?.id !== pr.base?.repo?.id
    )
      continue;
    const comments = paginated(
      `repos/:owner/:repo/issues/${pr.number}/comments`,
    );
    const authors = new Set(
      comments
        .filter(
          (comment) =>
            maintainer.has(comment.author_association) &&
            recordFrom(comment.body ?? ""),
        )
        .map((comment) => String(comment.user?.id)),
    );
    if (authors.size === 0) continue;
    if (!sha.test(pr.head?.sha))
      throw new Error("Missing PR head for checkpoint recovery");
    const livePr = {
      ...pr,
      state: "OPEN",
      isDraft: pr.draft,
      headRefOid: pr.head.sha,
      baseRefOid: pr.base?.sha,
    };
    const evidence = {};
    const checkpoints = new Set();
    for (const author of authors) {
      const { checkpoint } = loadRecoveryState(
        livePr,
        pr.number,
        comments,
        author,
        evidence,
      );
      if (checkpoint) checkpoints.add(checkpoint.commentId);
    }
    const current = comments.findLast((comment) => checkpoints.has(comment.id));
    if (current && String(current.user?.id) !== actor) {
      throw new Error(
        "The selected GitHub account differs from an existing orchestration checkpoint. Select the original saved login with SPACORY_GITHUB_LOGIN before starting recovery.",
      );
    }
  }
}

function ciGreen(number, approvedHead) {
  const { headRefOid, statusCheckRollup } = JSON.parse(
    gh("pr", "view", number, "--json", "headRefOid,statusCheckRollup"),
  );
  if (headRefOid !== approvedHead || !Array.isArray(statusCheckRollup))
    return false;

  const checks = statusCheckRollup.filter(
    (check) =>
      check.__typename === "CheckRun" || check.__typename === "StatusContext",
  );
  const builds = checks.filter(
    (check) =>
      check.__typename === "CheckRun" &&
      check.workflowName === "CI" &&
      check.name === "build-and-test",
  );
  const passing = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
  return (
    builds.length > 0 &&
    builds.every(
      (build) => build.status === "COMPLETED" && build.conclusion === "SUCCESS",
    ) &&
    checks.every((check) => passing.has(check.conclusion ?? check.state))
  );
}

function main([command, number, action, head, requests = "", role]) {
  if (!/^[1-9][0-9]*$/.test(number)) throw new Error("Invalid GitHub number");
  if (command === "check-actor") {
    checkExistingActor(number);
    return;
  }
  if (command === "ci-green") {
    if (!sha.test(action)) throw new Error("Invalid approved PR head");
    process.exitCode = ciGreen(number, action) ? 0 : 1;
    return;
  }
  if (command === "record") {
    const ids = requests ? requests.split(",") : [];
    if (
      !actions.has(action) ||
      !sha.test(head) ||
      !ids.every((id) => requestId.test(id)) ||
      (role !== undefined && !clarificationRoles.has(role))
    ) {
      throw new Error("Invalid dispatcher checkpoint");
    }
    gh(
      "pr",
      "comment",
      number,
      "--body",
      `${prefix}${JSON.stringify({ action, head, requests: ids, role })} -->`,
    );
    return;
  }
  if (command !== "read")
    throw new Error("Expected read, record, check-actor, or ci-green");
  const pr = JSON.parse(
    gh(
      "pr",
      "view",
      number,
      "--json",
      "state,isDraft,isCrossRepository,labels,headRefOid,baseRefOid",
    ),
  );
  if (!sha.test(pr.headRefOid) || !sha.test(pr.baseRefOid))
    throw new Error("Missing PR head or base SHA");
  const active = pr.state === "OPEN" && !pr.isDraft && !pr.isCrossRepository;
  const actor = active ? gh("api", "user", "--jq", ".id").trim() : "";
  const comments = active
    ? paginated(`repos/:owner/:repo/issues/${number}/comments`)
    : [];
  const { state } = active
    ? loadRecoveryState(pr, number, comments, actor)
    : readPrState(pr, [], [], actor);
  console.log(Object.values(state).join("|"));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`GitHub PR state: ${error.message}`);
    process.exitCode = 1;
  }
}
