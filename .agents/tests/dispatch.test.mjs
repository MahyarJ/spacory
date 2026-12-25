import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const scripts = fileURLToPath(new URL("../", import.meta.url));
const sha = (character) => character.repeat(40);

function mock() {
  const fs = require("node:fs");
  const [command, ...args] = process.argv.slice(2);
  const state = JSON.parse(fs.readFileSync(process.env.FIXTURE_STATE, "utf8"));
  const save = () =>
    fs.writeFileSync(process.env.FIXTURE_STATE, JSON.stringify(state));
  const output = (value) =>
    console.log(typeof value === "object" ? JSON.stringify(value) : value);
  const login =
    process.env.GH_TOKEN?.slice("mock-".length) ??
    process.env.SPACORY_GH_LOGIN ??
    state.activeLogin ??
    "fork-maintainer";
  const actor = login === "fork-maintainer" ? 42 : 73;
  const add = (body) => {
    const comment = {
      id: 100 + state.comments.length,
      user: { id: actor },
      author_association: "OWNER",
      created_at: new Date(
        Date.UTC(2026, 0, 1, 0, 0, state.comments.length + 1),
      ).toISOString(),
      body,
    };
    state.comments.push(comment);
    state.timeline.push({
      event: "commented",
      id: comment.id,
      created_at: comment.created_at,
    });
  };
  const arg = (name) => args[args.indexOf(name) + 1];
  if (command === "gh") {
    const [kind, verb, number] = args;
    if (process.env.GH_REPO !== "example-org/editor-fork")
      throw new Error("dispatcher did not select the fork from origin");
    if (kind === "auth") return;
    if (kind === "api") {
      if (verb === "user") {
        const field = arg("--jq");
        output(
          field === ".login"
            ? login
            : field === ".id"
              ? actor
              : `${login} ${actor}`,
        );
      } else if (verb === "graphql" && args.includes("--slurp")) {
        output([
          {
            data: {
              repository: {
                pullRequest: {
                  createdAt: state.createdAt,
                  timelineItems: { nodes: state.reviewEvents },
                },
              },
            },
          },
        ]);
      } else if (verb.includes("/pulls?")) {
        output([
          state.exists
            ? [
                {
                  number: 34,
                  head: { sha: state.head },
                  labels: state.labels.map((name) => ({ name })),
                },
              ]
            : [],
        ]);
      } else if (verb.endsWith("/comments"))
        output([
          verb.includes("/pulls/") ? state.inlineComments : state.comments,
        ]);
      else if (verb.includes("/compare/")) output(state.behind ?? 0);
      else if (verb.endsWith("/timeline") && args.includes("--slurp"))
        output([state.timeline ?? []]);
      else if (!verb.endsWith("/timeline")) throw new Error(args.join(" "));
      return;
    }
    if (kind === "repo")
      return output(
        args.includes("viewerPermission") ? "ADMIN" : "example-org/editor-fork",
      );
    if (verb === "list") {
      if (kind === "issue") {
        if (state.issueLabels.includes(arg("--label"))) output(12);
        if (state.laterIssueLabels.includes(arg("--label"))) output(13);
      } else if (state.exists) {
        const matches = args.includes("--label")
          ? state.labels.includes(arg("--label"))
          : arg("--jq").includes("+#12");
        if (matches) output(34);
      }
      return;
    }
    if (verb === "view") {
      const fields = arg("--json");
      if (kind === "issue") {
        for (const label of number === "12"
          ? state.issueLabels
          : state.laterIssueLabels)
          output(label);
      } else if (fields === "headRefOid") output(state.head);
      else if (fields === "headRefName") output("branch");
      else if (fields === "mergeable") output("MERGEABLE");
      else if (fields === "headRefOid,statusCheckRollup")
        output({
          headRefOid: state.ciHead ?? state.head,
          statusCheckRollup: state.ciChecks ?? [],
        });
      else if (fields === "body") output(12);
      else if (fields === "comments")
        output(
          state.comments.filter(({ body }) =>
            body.includes("**Engineer review**"),
          ).length,
        );
      else if (fields.startsWith("state,")) {
        output({
          state: state.exists ? "OPEN" : "CLOSED",
          isDraft: state.draft ?? false,
          isCrossRepository: false,
          labels: state.labels.map((name) => ({ name })),
          headRefOid: state.head,
          baseRefOid: "e".repeat(40),
        });
      } else throw new Error(args.join(" "));
      return;
    }
    if (verb === "edit") {
      const key =
        kind === "pr"
          ? "labels"
          : number === "12"
            ? "issueLabels"
            : "laterIssueLabels";
      if (args.includes("--remove-label"))
        state[key] = state[key].filter(
          (label) => !arg("--remove-label").split(",").includes(label),
        );
      if (
        args.includes("--add-label") &&
        !state[key].includes(arg("--add-label"))
      ) {
        const name = arg("--add-label");
        state[key].push(name);
        if (kind === "pr")
          state.timeline.push({
            event: "labeled",
            label: { name },
            created_at: state.comments.at(-1)?.created_at,
          });
      }
      if (
        kind === "pr" &&
        arg("--add-label") === "agent:clarifying" &&
        state.pushOnClarify
      ) {
        state.head = state.pushOnClarify.repeat(40);
        delete state.pushOnClarify;
        if (state.commentOnClarify) add(state.commentOnClarify);
      }
      if (
        kind === "pr" &&
        arg("--add-label") === "agent:review" &&
        state.labels.includes("agent:clarifying") &&
        state.commentOnClarifyHandoff
      ) {
        add(state.commentOnClarifyHandoff);
        if (state.inlineOnClarifyHandoff)
          state.inlineComments.push(state.comments.pop());
        delete state.commentOnClarifyHandoff;
      }
      return save();
    }
    if (verb === "merge") {
      state.merges.push(arg("--match-head-commit"));
      return save();
    }
    if (verb === "comment" && number === "34") {
      add(arg("--body"));
      return save();
    }
    throw new Error(args.join(" "));
  }
  if (command === "git") {
    if (args[2] === "remote")
      output("https://github.com/example-org/editor-fork.git");
    if (args.includes("--git-common-dir")) output(`${process.cwd()}/.git`);
    return;
  }
  if (command === "notify") return;
  if (process.env.SPACORY_WEBHOOK_SECRET)
    throw new Error("Webhook secret leaked into agent environment");
  const [mode, number, context] = args;
  state.calls.push({
    mode: mode ?? (command === "product" ? "cycle" : undefined),
    number,
    agent: command,
    head: state.head,
    context,
    resume: process.env.SPACORY_AGENT_RESUME_ID || null,
  });
  const entry = state.answers.shift() ?? {};
  if (entry.mode && entry.mode !== mode)
    throw new Error(`expected ${entry.mode}, got ${mode}`);
  const current = state.head;
  if (mode === "implement") state.exists = true;
  if (mode === "reconcile" && entry.push) state.behind = 0;
  if (entry.push) state.head = entry.push.repeat(40);
  if (!entry.noVerdict && (mode === "review" || mode === "acceptance")) {
    const role = mode === "review" ? "Engineer review" : "Product acceptance";
    const verdict =
      entry.verdict ?? (mode === "review" ? "approve" : "accepted");
    add(
      `**${role}**\n**Head:** ${current}\n${entry.clarify ? `**Clarify:** ${entry.clarify}\n` : ""}**Verdict:** ${verdict}`,
    );
  }
  if (mode === "clarify") {
    if (!entry.noReply)
      add(
        `**${command === "engineer" ? "Engineer" : "Product"} clarification**\nSummary`,
      );
    if (entry.comment) add(entry.comment);
  }
  save();
  process.exitCode = entry.exit ?? 0;
}

function fixture(t, overrides = {}, options = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "spacory-dispatch-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, ".agents");
  const bin = path.join(root, "bin");
  mkdirSync(dir);
  mkdirSync(bin);
  mkdirSync(path.join(root, ".git"));
  mkdirSync(path.join(dir, "logs"));
  copyFileSync(path.join(scripts, "engine.sh"), path.join(dir, "engine.sh"));
  cpSync(path.join(scripts, "bin"), path.join(dir, "bin"), { recursive: true });
  cpSync(path.join(scripts, "providers"), path.join(dir, "providers"), {
    recursive: true,
  });
  if (options.usage)
    writeFileSync(
      path.join(dir, "logs", "usage.jsonl"),
      `${JSON.stringify(options.usage)}\n`,
    );
  for (const filename of [
    "dispatch.sh",
    "github.sh",
    "pr-dispatch.sh",
    "pr-state.mjs",
    "usage.mjs",
  ]) {
    copyFileSync(path.join(scripts, filename), path.join(dir, filename));
  }
  const mockFile = path.join(root, "mock.cjs");
  writeFileSync(mockFile, `(${mock.toString()})();\n`);
  for (const [file, command] of [
    [path.join(bin, "gh"), "gh"],
    [path.join(bin, "git"), "git"],
    [path.join(dir, "run-engineer.sh"), "engineer"],
    [path.join(dir, "run-product.sh"), "product"],
    [path.join(dir, "notify.sh"), "notify"],
  ]) {
    writeFileSync(
      file,
      `#!/usr/bin/env bash\n${command === "gh" ? 'if [ "$1:$2" = auth:token ]; then printf "mock-%s\\n" "$6"; exit; fi\n' : ""}exec node '${mockFile}' ${command} "$@"\n`,
      { mode: 0o755 },
    );
  }
  const file = path.join(root, "state.json");
  const get = () => JSON.parse(readFileSync(file, "utf8"));
  const set = (state) => writeFileSync(file, JSON.stringify(state));
  set({
    head: sha("a"),
    createdAt: "2026-01-01T00:00:00Z",
    reviewEvents: [],
    exists: true,
    labels: ["agent:review"],
    issueLabels: [],
    laterIssueLabels: [],
    comments: [],
    inlineComments: [],
    timeline: [],
    calls: [],
    answers: [],
    merges: [],
    ...overrides,
  });
  const run = (...args) =>
    spawnSync("bash", [path.join(dir, "dispatch.sh"), ...args], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        FIXTURE_STATE: file,
        SPACORY_AGENT_USAGE_LOG: path.join(dir, "logs", "usage.jsonl"),
        SPACORY_DISPATCH_LOCK: path.join(root, "dispatch.lock"),
        SPACORY_AGENT_RETRIES: "0",
        SPACORY_SCHEDULED_PRODUCT_CYCLE: options.scheduledCycle ? "1" : "0",
        SPACORY_WEBHOOK_SECRET: "fixture-webhook-secret",
        SPACORY_MAX_ROUNDS: "5",
        SPACORY_AUTOMERGE: options.automerge ? "1" : "0",
        SPACORY_REVIEWER_RESUME: options.usage ? "1" : "0",
      },
      encoding: "utf8",
      timeout: 30000,
    });
  return {
    get,
    set,
    usage: () =>
      readFileSync(path.join(dir, "logs", "usage.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map(JSON.parse),
    run,
    dispatch: (...args) => {
      const result = run(...args);
      assert.equal(
        result.status,
        0,
        result.stdout + result.stderr + (result.error ?? ""),
      );
      return get();
    },
  };
}

const calls = (state) => state.calls.map(({ mode }) => mode);
const marker = (action, head, requests = [], role) =>
  `<!-- spacory-dispatch ${JSON.stringify({ action, head, requests, role })} -->`;
const comment = (
  id,
  body,
  user = 42,
  association = user === 42 ? "OWNER" : "NONE",
) => ({
  id,
  user: { id: user },
  author_association: association,
  created_at: `2026-01-01T00:00:${String(id - 99).padStart(2, "0")}.000Z`,
  body,
});

test("status checks, idle ticks and the default scheduled cycle launch no agents", (t) => {
  const f = fixture(t, { labels: [], exists: false });
  assert.deepEqual(calls(f.dispatch("status")), []);
  assert.deepEqual(calls(f.dispatch("tick")), []);
  assert.deepEqual(calls(f.dispatch("cycle")), []);
});

test("Product planning needs a scheduled opt-in or an explicit manual request", (t) => {
  const scheduled = fixture(t, {}, { scheduledCycle: true });
  assert.deepEqual(calls(scheduled.dispatch("cycle")), ["cycle"]);
  const manual = fixture(t);
  assert.deepEqual(calls(manual.dispatch("cycle", "--now")), ["cycle"]);
});

// Targeted wakes drive the entire loop without a scheduled scan.
test("implementation, Engineer request, pushed fix and approval hand off directly", (t) => {
  const f = fixture(t, {
    exists: false,
    labels: [],
    issueLabels: ["agent:ready"],
    answers: [
      { mode: "implement" },
      { mode: "review", verdict: "changes requested" },
      { mode: "resolve", push: "b" },
    ],
  });
  const state = f.dispatch("wake", "issue", "12");
  assert.deepEqual(f.usage()[0], {
    event: "eligible",
    pr: 34,
    at: state.createdAt,
  });
  assert.deepEqual(calls(state), [
    "implement",
    "review",
    "resolve",
    "review",
    "acceptance",
  ]);
  assert.deepEqual(state.labels, ["agent:accepted"]);
  assert.match(
    state.calls[3].context,
    new RegExp(`Previous head: ${sha("a")}`),
  );
  assert.match(state.calls[4].context, /Engineer's approval and evidence/);
  assert.deepEqual(calls(f.dispatch("wake", "pr", "34")), calls(state));
});

test("a clean PR runs Engineer then Product exactly once", (t) => {
  const queuedAt = "2026-01-01T00:06:00Z";
  const f = fixture(t, {
    reviewEvents: [
      {
        __typename: "LabeledEvent",
        createdAt: queuedAt,
        label: { name: "agent:review" },
      },
    ],
  });
  const state = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(state), ["review", "acceptance"]);
  assert.deepEqual(state.labels, ["agent:accepted"]);
  assert.deepEqual(calls(f.dispatch("wake", "pr", "34")), calls(state));
  assert.deepEqual(
    f.usage().filter(({ event }) => event === "eligible"),
    [{ event: "eligible", pr: 34, at: queuedAt }],
  );
});

test("a requested fix without a push blocks instead of restarting review", (t) => {
  const f = fixture(t, {
    answers: [{ mode: "review", verdict: "changes requested" }],
  });
  const state = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(state), ["review", "resolve"]);
  assert.deepEqual(state.labels, ["agent:blocked"]);
});

test("Product changes get an Engineer re-review before acceptance", (t) => {
  const f = fixture(t, {
    answers: [
      { mode: "review" },
      { mode: "acceptance", verdict: "changes requested" },
      { mode: "resolve", push: "b" },
    ],
  });
  const state = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(state), [
    "review",
    "acceptance",
    "resolve",
    "review",
    "acceptance",
  ]);
  assert.deepEqual(state.labels, ["agent:accepted"]);
});

for (const mode of ["review", "acceptance"]) {
  test(`a push during ${mode} never advances the previous verdict`, (t) => {
    const answers = mode === "review" ? [] : [{ mode: "review" }];
    answers.push({ mode, push: "b" });
    const f = fixture(t, { answers });
    const state = f.dispatch("wake", "pr", "34");
    assert.deepEqual(
      calls(state),
      mode === "review"
        ? ["review", "review", "acceptance"]
        : ["review", "acceptance", "review", "acceptance"],
    );
    assert.equal(state.calls.at(-1).head, sha("b"));
    assert.deepEqual(calls(f.dispatch("wake", "pr", "34")), calls(state));
  });
}

test("health check recovers a completed review on an orphaned in-flight label", (t) => {
  const f = fixture(t, {
    labels: ["agent:reviewing"],
    comments: [
      comment(100, marker("review", sha("a"))),
      comment(
        101,
        `**Engineer review**\n**Head:** ${sha("a")}\n**Verdict:** approve`,
      ),
    ],
  });
  const state = f.dispatch("tick");
  assert.deepEqual(calls(state), ["acceptance"]);
  assert.deepEqual(state.labels, ["agent:accepted"]);
  state.head = sha("b");
  f.set(state);
  assert.deepEqual(calls(f.dispatch("tick")), [
    "acceptance",
    "review",
    "acceptance",
  ]);
});

test("first startup protects existing checkpoints from a different active account", (t) => {
  const previous = {
    labels: ["agent:reviewing"],
    comments: [
      comment(100, marker("review", sha("a"))),
      comment(
        101,
        `**Engineer review**\n**Head:** ${sha("a")}\n**Verdict:** approve`,
      ),
    ],
  };
  const f = fixture(t, { ...previous, activeLogin: "another-maintainer" });
  const changed = f.get();
  for (const entrypoint of ["tick", "webhook"]) {
    const run = f.run(entrypoint);
    assert.equal(run.status, 1, run.stdout);
    assert.match(
      run.stderr,
      /differs from an existing orchestration checkpoint/,
    );
    assert.deepEqual(f.get(), changed);
  }
  f.set({ ...changed, activeLogin: "fork-maintainer" });
  assert.deepEqual(calls(f.dispatch("tick")), ["acceptance"]);
});

for (const earlierHead of [sha("a"), sha("b")]) {
  const caseName = earlierHead === sha("a") ? "an older head" : "the same head";
  test(`first startup uses the latest review owner after a superseded checkpoint on ${caseName}`, (t) => {
    const currentHead = sha("b");
    const f = fixture(t, {
      head: currentHead,
      labels: ["agent:reviewing"],
      comments: [
        comment(100, marker("review", earlierHead)),
        comment(101, marker("review", currentHead), 73, "MEMBER"),
        comment(
          102,
          `**Engineer review**\n**Head:** ${currentHead}\n**Verdict:** approve`,
          73,
          "MEMBER",
        ),
        comment(103, marker("review", currentHead), 99),
      ],
    });
    const first = f.run("tick");
    assert.equal(first.status, 1, first.stdout);
    assert.match(
      first.stderr,
      /differs from an existing orchestration checkpoint/,
    );
    assert.deepEqual(calls(f.get()), []);
    f.set({ ...f.get(), activeLogin: "another-maintainer" });
    assert.deepEqual(calls(f.dispatch("tick")), ["acceptance"]);
  });
}

test("first startup can start a fresh review when only the old head has a checkpoint", (t) => {
  const f = fixture(t, {
    head: sha("b"),
    labels: ["agent:review"],
    comments: [comment(100, marker("review", sha("a")))],
    activeLogin: "another-maintainer",
  });
  assert.deepEqual(calls(f.dispatch("tick")), ["review", "acceptance"]);
});

for (const kind of ["comment", "inline", "none"]) {
  const description =
    kind === "none" ? "no pending request" : `a pending ${kind} request`;
  test(`first startup checks a completed clarification handoff with ${description}`, (t) => {
    const pending = comment(
      102,
      "Check the follow-up.\n/agent clarify engineer",
    );
    const f = fixture(t, {
      labels: ["agent:review"],
      comments: [
        comment(100, "Check the initial request.\n/agent clarify engineer"),
        comment(101, marker("clarified", sha("a"), ["comment-100"])),
        ...(kind === "comment" ? [pending] : []),
      ],
      inlineComments: kind === "inline" ? [pending] : [],
      activeLogin: "another-maintainer",
    });

    if (kind === "none") {
      assert.deepEqual(calls(f.dispatch("tick")), ["review", "acceptance"]);
      return;
    }
    const before = f.get();
    const wrongAccount = f.run("tick");
    assert.equal(wrongAccount.status, 1, wrongAccount.stdout);
    assert.match(
      wrongAccount.stderr,
      /differs from an existing orchestration checkpoint/,
    );
    assert.deepEqual(f.get(), before);

    f.set({ ...before, activeLogin: "fork-maintainer" });
    const recovered = f.dispatch("tick");
    assert.deepEqual(calls(recovered), ["clarify", "review", "acceptance"]);
    assert.ok(
      recovered.calls[0].context.includes(
        `requests in this run: ${kind}-${pending.id}.`,
      ),
    );
  });
}

test("first startup protects an interrupted push checkpoint after the PR head moves", (t) => {
  const f = fixture(t, {
    head: sha("b"),
    labels: ["agent:resolving"],
    comments: [comment(100, marker("resolve", sha("a")))],
    activeLogin: "another-maintainer",
  });
  const first = f.run("tick");
  assert.equal(first.status, 1, first.stdout);
  assert.match(
    first.stderr,
    /differs from an existing orchestration checkpoint/,
  );
  assert.deepEqual(calls(f.get()), []);
  f.set({ ...f.get(), activeLogin: "fork-maintainer" });
  assert.deepEqual(calls(f.dispatch("tick")), ["review", "acceptance"]);
});

test("recovery and webhook startup stop after the deployment account changes", (t) => {
  const f = fixture(t, {
    labels: ["agent:reviewing"],
    comments: [
      comment(100, marker("review", sha("a"))),
      comment(
        101,
        `**Engineer review**\n**Head:** ${sha("a")}\n**Verdict:** approve`,
      ),
    ],
  });
  f.dispatch("status");
  const original = f.get();
  const changed = { ...original, activeLogin: "another-maintainer" };
  f.set(changed);
  for (const entrypoint of ["tick", "webhook"]) {
    const run = f.run(entrypoint);
    assert.equal(run.status, 1, run.stdout);
    assert.match(run.stderr, /account differs from this deployment/);
    assert.deepEqual(f.get(), changed);
  }
  f.set(original);
  assert.deepEqual(calls(f.dispatch("tick")), ["acceptance"]);
});

test("health check recognizes a push already made by an interrupted Resolve", (t) => {
  const f = fixture(t, {
    head: sha("b"),
    labels: ["agent:resolving"],
    comments: [comment(100, marker("resolve", sha("a")))],
  });
  assert.deepEqual(calls(f.dispatch("tick")), ["review", "acceptance"]);
});

test("clarify waits for a comment, and an explicit lane keeps the other agent idle", (t) => {
  const f = fixture(t, { labels: ["agent:clarify"] });
  const state = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(state), []);
  state.comments.push(
    comment(100, "Please clarify the copy.\n/agent clarify product"),
  );
  f.set(state);
  const complete = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(complete), ["clarify", "review", "acceptance"]);
  assert.equal(complete.calls[0].agent, "product");
  assert.match(complete.calls[0].context, /comment-100/);
  assert.deepEqual(calls(f.dispatch("wake", "pr", "34")), calls(complete));
});

test("conditional approval can clarify an artifact without a human comment", (t) => {
  const f = fixture(t, {
    answers: [
      {
        mode: "review",
        verdict: "approve pending non-code fixes",
        clarify: "engineer",
      },
    ],
  });
  const state = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(state), ["review", "clarify", "review", "acceptance"]);
  assert.equal(state.calls[1].agent, "engineer");
  assert.deepEqual(state.labels, ["agent:accepted"]);
});

test("an unavailable reviewer session falls back to a fresh pass for the same head", (t) => {
  const session = "951bd111-72e7-489f-a22d-2dcb6bff6cc1";
  const f = fixture(
    t,
    {
      head: sha("b"),
      labels: ["agent:resolving"],
      comments: [
        comment(100, marker("review", sha("a"))),
        comment(
          101,
          `**Engineer review**\n**Head:** ${sha("a")}\n**Verdict:** changes requested`,
        ),
        comment(102, marker("resolve", sha("a"))),
      ],
      answers: [{ mode: "review", noVerdict: true, exit: 1 }],
    },
    {
      usage: {
        event: "run",
        role: "reviewer",
        mode: "review",
        pr: 34,
        head: sha("a"),
        provider: "claude",
        configuredModel: null,
        exitCode: 0,
        session,
      },
    },
  );
  const state = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(state), ["review", "review", "acceptance"]);
  assert.deepEqual(
    state.calls.map((call) => call.resume),
    [session, null, null],
  );
  assert.ok(state.calls[1].context.includes("comment 101"));
});

test("recovery picks up the newest live label after an interrupted label swap", (t) => {
  const f = fixture(t, {
    head: sha("b"),
    labels: ["agent:resolving", "agent:review"],
    timeline: [
      { event: "labeled", label: { name: "agent:resolving" } },
      { event: "labeled", label: { name: "agent:review" } },
    ],
    comments: [comment(100, marker("resolve", sha("a")))],
  });
  const state = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(state), ["review", "acceptance"]);
  assert.deepEqual(state.labels, ["agent:accepted"]);
});

test("merge requires a successful CI build on the approved head", (t) => {
  const build = {
    __typename: "CheckRun",
    name: "build-and-test",
    workflowName: "CI",
    status: "COMPLETED",
    conclusion: "SUCCESS",
  };
  const preview = { ...build, name: "preview", workflowName: "PR preview" };
  const pendingBuild = { ...build, status: "IN_PROGRESS", conclusion: null };
  const f = fixture(t, { ciChecks: [pendingBuild] }, { automerge: true });
  const accepted = f.dispatch("wake", "pr", "34");
  assert.deepEqual(accepted.labels, ["agent:accepted"]);
  assert.deepEqual(accepted.merges, []);

  for (const [description, ciChecks, ciHead] of [
    ["missing checks", []],
    ["successful preview only", [preview]],
    ["build in another workflow", [{ ...build, workflowName: "Other" }]],
    ["skipped build", [{ ...build, conclusion: "SKIPPED" }]],
    ["failed additional check", [build, { ...preview, conclusion: "FAILURE" }]],
    ["checks for another head", [build], sha("b")],
  ]) {
    f.set({ ...accepted, ciChecks, ciHead });
    const waiting = f.dispatch("wake", "pr", "34");
    assert.deepEqual(waiting.merges, [], description);
    assert.deepEqual(waiting.labels, ["agent:accepted"], description);
    assert.deepEqual(waiting.calls, accepted.calls, description);
  }

  f.set({
    ...accepted,
    ciChecks: [build, { ...preview, conclusion: "SKIPPED" }],
  });
  const done = f.dispatch("wake", "pr", "34");
  assert.deepEqual(done.merges, [sha("a")]);
  assert.deepEqual(done.calls, accepted.calls);
});

test("a stale base reconciles and requires approvals for the new head", (t) => {
  const f = fixture(t, {
    behind: 1,
    answers: [
      { mode: "review" },
      { mode: "acceptance" },
      { mode: "reconcile", push: "b" },
    ],
  });
  const state = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(state), [
    "review",
    "acceptance",
    "reconcile",
    "review",
    "acceptance",
  ]);
  assert.equal(state.calls.at(-1).head, sha("b"));
});

for (const draft of [false, true]) {
  test(`recovery scans past an issue with an existing ${draft ? "draft" : "managed"} PR`, (t) => {
    const f = fixture(t, {
      draft,
      labels: ["agent:blocked"],
      issueLabels: ["agent:ready"],
      laterIssueLabels: ["agent:ready"],
    });
    const state = f.dispatch("tick");
    assert.deepEqual(state.issueLabels, draft ? ["agent:ready"] : []);
    assert.deepEqual(
      state.calls.map(({ mode, number }) => [mode, number]),
      [["implement", "13"]],
    );
  });
}

test("manual clarification queued after a push waits for the question", (t) => {
  const f = fixture(t, {
    head: sha("b"),
    labels: ["agent:clarify"],
    comments: [
      comment(100, marker("review", sha("a"))),
      comment(
        101,
        `**Engineer review**\n**Head:** ${sha("a")}\n**Verdict:** approve`,
      ),
    ],
  });
  const waiting = f.dispatch("wake", "pr", "34");
  assert.deepEqual(waiting.labels, ["agent:clarify"]);
  assert.deepEqual(calls(waiting), []);
  waiting.comments.push(
    comment(102, "Clarify the copy.\n/agent clarify product"),
  );
  f.set(waiting);
  const done = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(done), ["clarify", "review", "acceptance"]);
  assert.equal(done.calls[0].agent, "product");
});

test("a push invalidates a queued conditional clarification for the old head", (t) => {
  const f = fixture(t, {
    pushOnClarify: "b",
    answers: [
      {
        mode: "review",
        verdict: "approve pending non-code fixes",
        clarify: "product",
      },
    ],
  });
  const state = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(state), ["review", "review", "acceptance"]);
  assert.deepEqual(state.labels, ["agent:accepted"]);
  assert.equal(state.calls[1].head, sha("b"));
});

test("an explicit review after blocked Resolve replaces the prior same-head verdict", (t) => {
  const f = fixture(t, {
    answers: [{ mode: "review", verdict: "changes requested" }],
  });
  const blocked = f.dispatch("wake", "pr", "34");
  assert.deepEqual(blocked.labels, ["agent:blocked"]);
  blocked.labels = ["agent:review"];
  f.set(blocked);
  const done = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(done), ["review", "resolve", "review", "acceptance"]);
  assert.deepEqual(done.labels, ["agent:accepted"]);
  assert.equal(done.calls[2].head, sha("a"));
});

test("a maintainer question takes priority over an expired conditional clarification", (t) => {
  const question = "Clarify the revised behavior.\n/agent clarify product";
  const f = fixture(t, {
    pushOnClarify: "b",
    commentOnClarify: question,
    answers: [
      {
        mode: "review",
        verdict: "approve pending non-code fixes",
        clarify: "engineer",
      },
    ],
  });
  const state = f.dispatch("wake", "pr", "34");
  assert.deepEqual(calls(state), ["review", "clarify", "review", "acceptance"]);
  const [, clarify] = state.calls;
  assert.equal(clarify.agent, "product");
  assert.equal(clarify.head, sha("b"));
  const request = state.comments.find(({ body }) => body === question);
  assert.match(
    clarify.context,
    new RegExp(`requests in this run: comment-${request.id}\\.`),
  );
});

test("a push during Engineer clarification skips the remaining conditional Product lane", (t) => {
  const f = fixture(t, {
    answers: [
      {
        mode: "review",
        verdict: "approve pending non-code fixes",
        clarify: "both",
      },
      { mode: "clarify", push: "b" },
    ],
  });
  const state = f.dispatch("wake", "pr", "34");
  assert.deepEqual(
    state.calls.map(({ mode, agent, head }) => [mode, agent, head]),
    [
      ["review", "engineer", sha("a")],
      ["clarify", "engineer", sha("a")],
      ["review", "engineer", sha("b")],
      ["acceptance", "product", sha("b")],
    ],
  );
  assert.deepEqual(state.labels, ["agent:accepted"]);
});

for (const timing of [
  "explicit while replying",
  "plain while replying",
  "plain during handoff",
  "inline during handoff",
]) {
  test(`clarification drains a late ${timing} request before re-review`, (t) => {
    const first = "Clarify the revised scope.\n/agent clarify product";
    const inline = timing.startsWith("inline");
    const explicit = inline || timing.startsWith("explicit");
    const question = explicit
      ? "Clarify the revision handling.\n/agent clarify engineer"
      : "Does the revised behavior also handle this case?";
    const duringHandoff = timing.endsWith("handoff");
    const f = fixture(t, {
      pushOnClarify: "b",
      commentOnClarify: first,
      commentOnClarifyHandoff: duringHandoff ? question : null,
      inlineOnClarifyHandoff: inline,
      answers: [
        {
          mode: "review",
          verdict: "approve pending non-code fixes",
          clarify: "engineer",
        },
        { mode: "clarify", comment: duringHandoff ? null : question },
      ],
    });
    const done = f.dispatch("wake", "pr", "34");
    const lateRoles = explicit ? ["engineer"] : ["engineer", "product"];
    assert.deepEqual(
      done.calls.map(({ mode, agent }) => [mode, agent]),
      [
        ["review", "engineer"],
        ["clarify", "product"],
        ...lateRoles.map((agent) => ["clarify", agent]),
        ["review", "engineer"],
        ["acceptance", "product"],
      ],
    );
    const lateComments = inline ? done.inlineComments : done.comments;
    const lateComment = lateComments.find(({ body }) => body === question);
    const requestId = `${inline ? "inline" : "comment"}-${lateComment.id}`;
    for (const clarification of done.calls.slice(2, -2)) {
      assert.match(
        clarification.context,
        new RegExp(`requests in this run: ${requestId}\\.`),
      );
    }
    assert.deepEqual(done.labels, ["agent:accepted"]);
    assert.deepEqual(f.dispatch("wake", "pr", "34").calls, done.calls);
  });
}

test("recovery resumes a recorded clarification before the label swap", (t) => {
  const head = sha("a");
  const recorded = marker("clarify", head, ["comment-101"], "engineer");
  const f = fixture(t, {
    labels: ["agent:review"],
    timeline: [
      { event: "labeled", label: { name: "agent:blocked" } },
      { event: "labeled", label: { name: "agent:review" } },
      { event: "commented", id: 102 },
    ],
    comments: [
      comment(100, marker("clarified", head, ["comment-99"])),
      comment(101, "Check one more detail.\n/agent clarify engineer"),
      comment(102, recorded),
    ],
  });
  const done = f.dispatch("tick");
  assert.deepEqual(
    done.calls.map(({ mode, agent }) => [mode, agent]),
    [
      ["clarify", "engineer"],
      ["review", "engineer"],
      ["acceptance", "product"],
    ],
  );
  assert.equal(done.comments.filter(({ body }) => body === recorded).length, 1);
  assert.deepEqual(done.labels, ["agent:accepted"]);
});

for (const productReplied of [true, false]) {
  test(`recovery drains a recorded batch with ${productReplied ? "both replies" : "one reply"} before a new question`, (t) => {
    const head = sha("a");
    const first = "comment-100";
    const lateNumber = productReplied ? 104 : 103;
    const late = `comment-${lateNumber}`;
    const recorded = marker("clarify", head, [first]);
    const f = fixture(t, {
      labels: ["agent:clarifying"],
      comments: [
        comment(100, "Clarify how this should work."),
        comment(101, recorded),
        comment(102, "**Engineer clarification**\nFirst reply."),
        ...(productReplied
          ? [comment(103, "**Product clarification**\nFirst reply.")]
          : []),
        comment(
          lateNumber,
          "Check the technical edge case.\n/agent clarify engineer",
        ),
      ],
    });
    const done = f.dispatch("tick");
    const clarifications = done.calls.filter(({ mode }) => mode === "clarify");
    assert.deepEqual(
      clarifications.map(({ agent }) => agent),
      productReplied ? ["engineer"] : ["product", "engineer"],
    );
    assert.match(
      clarifications.at(-1).context,
      new RegExp(`requests in this run: ${late}\\.`),
    );
    if (!productReplied)
      assert.match(
        clarifications[0].context,
        new RegExp(`requests in this run: ${first}\\.`),
      );
    const finished = done.comments.filter(({ body }) =>
      body.startsWith('<!-- spacory-dispatch {"action":"clarified"'),
    );
    assert.deepEqual(
      finished.map(
        ({ body }) =>
          JSON.parse(body.slice("<!-- spacory-dispatch ".length, -4)).requests,
      ),
      [[first], [late]],
    );
    assert.deepEqual(done.labels, ["agent:accepted"]);
  });
}

for (const recovery of ["review", "legacy review", "clarify"]) {
  test(`a maintainer can choose ${recovery} after a clarification blocks`, (t) => {
    const chosenStep = recovery === "legacy review" ? "review" : recovery;
    const question = "Clarify this PR before we merge.";
    const f = fixture(t, {
      labels: ["agent:clarify"],
      comments: [comment(100, question)],
      answers: [{ mode: "clarify" }, { mode: "clarify", noReply: true }],
    });
    const blocked = f.dispatch("wake", "pr", "34");
    assert.deepEqual(blocked.labels, ["agent:blocked"]);
    assert.deepEqual(
      blocked.calls.map(({ agent }) => agent),
      ["engineer", "product"],
    );
    blocked.labels = [`agent:${chosenStep}`];
    // GitHub can emit both labels and the checkpoint within a single second.
    const created_at = blocked.timeline.find(
      ({ event }) => event === "commented",
    ).created_at;
    blocked.timeline.find(
      ({ label }) => label?.name === "agent:blocked",
    ).created_at = created_at;
    blocked.timeline.push(
      { event: "unlabeled", label: { name: "agent:blocked" }, created_at },
      { event: "labeled", label: { name: `agent:${chosenStep}` }, created_at },
    );
    if (recovery === "review") blocked.timeline = [];
    if (recovery === "legacy review") {
      blocked.comments = blocked.comments.filter(
        ({ body }) =>
          !body.startsWith(
            '<!-- spacory-dispatch {"action":"clarification-blocked"',
          ),
      );
    }
    f.set(blocked);
    const done = f.dispatch("tick");
    const expected = [
      ["review", "engineer"],
      ["acceptance", "product"],
    ];
    if (chosenStep === "clarify") expected.unshift(["clarify", "product"]);
    assert.deepEqual(
      done.calls.slice(2).map(({ mode, agent }) => [mode, agent]),
      expected,
    );
    assert.deepEqual(done.labels, ["agent:accepted"]);
  });
}
