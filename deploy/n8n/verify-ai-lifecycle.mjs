import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const mode = process.argv[2];
const endpoint = "http://127.0.0.1:3000/graphql";
let accessToken;
const refreshTokens = [];

assert.equal(process.env.NODE_ENV, "production");
assert.equal(process.env.AI_PLANNER_PROVIDER, "n8n");
assert.equal(process.env.AI_N8N_PRODUCTION_ENABLED, "true");
assert.equal(process.env.AI_N8N_GENERAL_PLANNING, "true");
assert.equal(new URL(process.env.DATABASE_URL).pathname, "/taskforge_production_qa");

async function raw(query, variables = {}) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = await response.json();
  return { response, body };
}

async function gql(query, variables = {}) {
  const { response, body } = await raw(query, variables);
  if (!response.ok || body.errors?.length) {
    const codes = body.errors?.map((error) => error.extensions?.code ?? "UNKNOWN");
    throw new Error(`GraphQL request failed: ${codes?.join(",") ?? response.status}`);
  }
  return body.data;
}

async function expectRejected(query, variables) {
  const { body } = await raw(query, variables);
  assert.ok(Array.isArray(body.errors) && body.errors.length > 0);
  assert.ok(
    body.data == null || Object.values(body.data).every((value) => value === null),
  );
}

async function createIdentity(label) {
  const nonce = randomUUID();
  const email = `phase2-${label}-${nonce}@example.com`;
  const password = randomBytes(24).toString("hex");
  await gql(
    `mutation ($input: RegisterInput!) { register(input: $input) { id } }`,
    {
      input: {
        name: `Synthetic ${label} QA`,
        email,
        password,
        organizationName: `Phase 2 ${label} ${nonce}`,
      },
    },
  );
  const login = await gql(
    `mutation ($input: LoginInput!) {
      login(input: $input) { accessToken refreshToken }
    }`,
    { input: { email, password } },
  );
  accessToken = login.login.accessToken;
  refreshTokens.push(login.login.refreshToken);
  const organizations = await gql(`query { myOrganizations { id } }`);
  assert.equal(organizations.myOrganizations.length, 1);
  return {
    accessToken,
    organizationId: organizations.myOrganizations[0].id,
  };
}

async function createDraft(organizationId, label, document) {
  const project = await gql(
    `mutation ($input: CreateProjectInput!) {
      createProject(input: $input) { id }
    }`,
    {
      input: {
        organizationId,
        name: `Synthetic ${label} planner QA`,
        description: "Isolated synthetic Phase 2 verification",
      },
    },
  );
  const projectId = project.createProject.id;
  const draft = await gql(
    `mutation ($input: CreateAiPlanningDraftInput!) {
      createAiPlanningDraft(input: $input) {
        id currentVersion status document
      }
    }`,
    {
      input: {
        organizationId,
        projectId,
        requirements:
          "Build a fictional small e-commerce demo with catalog, cart, checkout, and automated integration tests. Keep the plan concise and synthetic.",
        ...(document ? { document: JSON.stringify(document) } : {}),
      },
    },
  );
  assert.equal(draft.createAiPlanningDraft.currentVersion, 1);
  assert.equal(draft.createAiPlanningDraft.status, "DRAFT");
  return { projectId, draftId: draft.createAiPlanningDraft.id };
}

const requestMutation = `mutation ($input: RequestAiPlanningJobInput!) {
  requestAiPlanningJob(input: $input) {
    id action status reservationStatus baseVersion resultVersion errorCode
  }
}`;

async function waitForJob(organizationId, jobId) {
  for (let attempt = 0; attempt < 90; attempt += 1) {
    const result = await gql(
      `query ($organizationId: ID!, $jobId: ID!) {
        aiPlanningJob(organizationId: $organizationId, jobId: $jobId) {
          id action status reservationStatus baseVersion resultVersion errorCode
        }
      }`,
      { organizationId, jobId },
    );
    const job = result.aiPlanningJob;
    if (["SUCCEEDED", "FAILED", "CANCELLED", "STALE"].includes(job.status)) {
      return job;
    }
    await sleep(2_000);
  }
  throw new Error("AI planning job timed out");
}

async function getDraft(organizationId, draftId) {
  const result = await gql(
    `query ($organizationId: ID!, $draftId: ID!) {
      aiPlanningDraft(organizationId: $organizationId, draftId: $draftId) {
        id organizationId projectId status currentVersion document
      }
    }`,
    { organizationId, draftId },
  );
  return result.aiPlanningDraft;
}

async function usage(organizationId, projectId) {
  const result = await gql(
    `query ($input: AiPlanningUsageInput!) {
      aiPlanningUsage(input: $input) {
        scope limit usedRequests reservedRequests inFlight inputTokens outputTokens
      }
    }`,
    { input: { organizationId, projectId } },
  );
  return result.aiPlanningUsage;
}

async function verifyCancellation() {
  const identity = await createIdentity("cancel");
  const { projectId, draftId } = await createDraft(
    identity.organizationId,
    "cancellation",
  );
  const key = randomUUID();
  const requested = await gql(requestMutation, {
    input: {
      organizationId: identity.organizationId,
      draftId,
      expectedVersion: 1,
      action: "GENERATE",
      privacyAcknowledged: true,
      idempotencyKey: key,
    },
  });
  assert.ok(["PENDING", "QUEUED"].includes(requested.requestAiPlanningJob.status));
  const cancelled = await gql(
    `mutation ($organizationId: ID!, $jobId: ID!) {
      cancelAiPlanningJob(organizationId: $organizationId, jobId: $jobId) {
        id status reservationStatus
      }
    }`,
    {
      organizationId: identity.organizationId,
      jobId: requested.requestAiPlanningJob.id,
    },
  );
  assert.equal(cancelled.cancelAiPlanningJob.status, "CANCELLED");
  assert.equal(cancelled.cancelAiPlanningJob.reservationStatus, "RELEASED");
  const counters = await usage(identity.organizationId, projectId);
  assert.ok(counters.every((row) => row.inFlight === 0));
  console.log("PASS cancellation released quota without provider execution");
}

async function verifyLifecycle() {
  const primary = await createIdentity("lifecycle");
  const { projectId, draftId } = await createDraft(
    primary.organizationId,
    "full lifecycle",
  );
  const before = await usage(primary.organizationId, projectId);

  await expectRejected(requestMutation, {
    input: {
      organizationId: primary.organizationId,
      draftId,
      expectedVersion: 1,
      action: "GENERATE",
      privacyAcknowledged: false,
      idempotencyKey: randomUUID(),
    },
  });
  console.log("PASS privacy acknowledgement enforced");

  let version = 1;
  let previousDocument;
  const operations = [
    ["GENERATE", undefined],
    [
      "ADD",
      "Add exactly one root task for checkout integration testing. Preserve every existing task and dependency unchanged.",
    ],
    [
      "IMPROVE",
      "Improve existing task descriptions and acceptance checklists without expanding project scope.",
    ],
  ];

  for (const [action, instruction] of operations) {
    const key = randomUUID();
    const input = {
      organizationId: primary.organizationId,
      draftId,
      expectedVersion: version,
      action,
      privacyAcknowledged: true,
      idempotencyKey: key,
      ...(instruction ? { instruction } : {}),
    };
    const requested = await gql(requestMutation, { input });

    if (action === "GENERATE") {
      const replay = await gql(requestMutation, { input });
      assert.equal(replay.requestAiPlanningJob.id, requested.requestAiPlanningJob.id);
      await expectRejected(requestMutation, {
        input: { ...input, action: "ADD", instruction: "Add one test task." },
      });
      console.log("PASS request replay and conflict protection");
    }

    const job = await waitForJob(
      primary.organizationId,
      requested.requestAiPlanningJob.id,
    );
    assert.equal(job.status, "SUCCEEDED", `${action} failed with ${job.errorCode}`);
    assert.equal(job.reservationStatus, "SETTLED");
    assert.equal(job.baseVersion, version);
    assert.equal(job.resultVersion, version + 1);

    const draft = await getDraft(primary.organizationId, draftId);
    assert.equal(draft.currentVersion, version + 1);
    const document = JSON.parse(draft.document);
    assert.ok(document.tasks.length >= 1 && document.tasks.length <= 10);

    if (action === "ADD") {
      for (const task of previousDocument.tasks) {
        assert.deepEqual(document.tasks.find((item) => item.ref === task.ref), task);
      }
      for (const dependency of previousDocument.dependencies) {
        assert.ok(
          document.dependencies.some(
            (item) =>
              item.taskRef === dependency.taskRef &&
              item.blockingTaskRef === dependency.blockingTaskRef,
          ),
        );
      }
      assert.equal(document.tasks.length, previousDocument.tasks.length + 1);
    }

    previousDocument = document;
    version += 1;
    console.log(`PASS live Gemini ${action} immutable version ${version}`);
  }

  const after = await usage(primary.organizationId, projectId);
  assert.equal(after.length, 2);
  for (const row of after) {
    const prior = before.find((item) => item.scope === row.scope);
    assert.ok(row.limit > 0);
    assert.equal(row.inFlight, 0);
    assert.equal(row.reservedRequests, 0);
    assert.equal(row.usedRequests, prior.usedRequests + operations.length);
    assert.ok(row.inputTokens > prior.inputTokens);
    assert.ok(row.outputTokens > prior.outputTokens);
  }
  console.log("PASS live user/organization quota accounting");


  const userQuota = after.find(row => row.scope === "USER");
  assert.ok(userQuota);
  assert.equal(userQuota.limit, 3);
  assert.equal(userQuota.usedRequests, userQuota.limit);
  assert.equal(userQuota.reservedRequests, 0);

  await assert.rejects(
    gql(requestMutation, {
      input: {
        organizationId: primary.organizationId,
        draftId,
        expectedVersion: version,
        action: "REGENERATE",
        instruction: "Regenerate the existing fictional project plan.",
        privacyAcknowledged: true,
        idempotencyKey: randomUUID(),
      },
    }),
    /GraphQL request failed: CONFLICT/,
  );

  assert.deepEqual(
    await usage(primary.organizationId, projectId),
    after,
  );

  const unchangedDraft = await getDraft(primary.organizationId, draftId);
  assert.equal(unchangedDraft.currentVersion, version);

  console.log("PASS daily quota enforcement without additional reservation");

  const approvalKey = randomUUID();
  const approvalInput = {
    organizationId: primary.organizationId,
    draftId,
    expectedVersion: version,
    idempotencyKey: approvalKey,
  };
  const approved = await gql(
    `mutation ($input: ApproveAiPlanningDraftInput!) {
      approveAiPlanningDraft(input: $input) { draftId taskIds alreadyApproved }
    }`,
    { input: approvalInput },
  );
  assert.equal(approved.approveAiPlanningDraft.draftId, draftId);
  assert.equal(approved.approveAiPlanningDraft.alreadyApproved, false);
  assert.ok(approved.approveAiPlanningDraft.taskIds.length > 0);

  const replayedApproval = await gql(
    `mutation ($input: ApproveAiPlanningDraftInput!) {
      approveAiPlanningDraft(input: $input) { draftId taskIds alreadyApproved }
    }`,
    { input: approvalInput },
  );
  assert.equal(replayedApproval.approveAiPlanningDraft.alreadyApproved, true);
  assert.deepEqual(
    replayedApproval.approveAiPlanningDraft.taskIds,
    approved.approveAiPlanningDraft.taskIds,
  );

  for (const taskId of approved.approveAiPlanningDraft.taskIds) {
    const task = await gql(
      `query ($organizationId: ID!, $taskId: ID!) {
        task(organizationId: $organizationId, taskId: $taskId) {
          id organizationId projectId title parentId
        }
      }`,
      { organizationId: primary.organizationId, taskId },
    );
    assert.equal(task.task.organizationId, primary.organizationId);
    assert.equal(task.task.projectId, projectId);
    assert.ok(task.task.title.length > 0);
  }
  console.log("PASS approval replay and task creation/readback");

  const firstTaskId = approved.approveAiPlanningDraft.taskIds[0];
  const secondary = await createIdentity("isolation");
  await expectRejected(
    `query ($organizationId: ID!, $draftId: ID!) {
      aiPlanningDraft(organizationId: $organizationId, draftId: $draftId) { id }
    }`,
    { organizationId: primary.organizationId, draftId },
  );
  await expectRejected(
    `query ($organizationId: ID!, $taskId: ID!) {
      task(organizationId: $organizationId, taskId: $taskId) { id }
    }`,
    { organizationId: primary.organizationId, taskId: firstTaskId },
  );
  assert.notEqual(secondary.organizationId, primary.organizationId);
  console.log("PASS tenant isolation for plans and created tasks");
}

async function verifyRefinementsAndApproval() {
  const primary = await createIdentity("refinement");
  const seededDocument = {
    schemaVersion: 1,
    tasks: [
      {
        ref: "catalog",
        title: "Build product catalog",
        description: "Implement a fictional product listing.",
        priority: "HIGH",
        dueDate: null,
        checklist: [{ content: "Create the catalog endpoint" }],
        subtasks: [],
      },
      {
        ref: "checkout",
        title: "Build checkout",
        description: "Implement a fictional checkout flow.",
        priority: "HIGH",
        dueDate: null,
        checklist: [{ content: "Validate the shopping cart" }],
        subtasks: [],
      },
    ],
    dependencies: [{ taskRef: "checkout", blockingTaskRef: "catalog" }],
  };
  const { projectId, draftId } = await createDraft(
    primary.organizationId,
    "refinement and approval",
    seededDocument,
  );
  const before = await usage(primary.organizationId, projectId);
  let version = 1;

  for (const [action, instruction] of [
    [
      "IMPROVE",
      "Improve existing task descriptions and acceptance checklists without expanding project scope.",
    ],
    [
      "REGENERATE",
      "Regenerate a concise plan for the same fictional e-commerce demo requirements.",
    ],
  ]) {
    const requested = await gql(requestMutation, {
      input: {
        organizationId: primary.organizationId,
        draftId,
        expectedVersion: version,
        action,
        instruction,
        privacyAcknowledged: true,
        idempotencyKey: randomUUID(),
      },
    });
    const job = await waitForJob(
      primary.organizationId,
      requested.requestAiPlanningJob.id,
    );
    assert.equal(job.status, "SUCCEEDED", `${action} failed with ${job.errorCode}`);
    assert.equal(job.reservationStatus, "SETTLED");
    assert.equal(job.baseVersion, version);
    assert.equal(job.resultVersion, version + 1);
    const draft = await getDraft(primary.organizationId, draftId);
    assert.equal(draft.currentVersion, version + 1);
    const document = JSON.parse(draft.document);
    assert.ok(document.tasks.length >= 1 && document.tasks.length <= 10);
    version += 1;
    console.log(`PASS live Gemini ${action} immutable version ${version}`);
  }

  const after = await usage(primary.organizationId, projectId);
  assert.equal(after.length, 2);
  for (const row of after) {
    const prior = before.find((item) => item.scope === row.scope);
    assert.ok(row.limit > 0);
    assert.equal(row.inFlight, 0);
    assert.equal(row.reservedRequests, 0);
    assert.equal(row.usedRequests, prior.usedRequests + 2);
    assert.ok(row.inputTokens > prior.inputTokens);
    assert.ok(row.outputTokens > prior.outputTokens);
  }
  console.log("PASS live user/organization quota accounting");

  const approvalInput = {
    organizationId: primary.organizationId,
    draftId,
    expectedVersion: version,
    idempotencyKey: randomUUID(),
  };
  const approvalMutation = `mutation ($input: ApproveAiPlanningDraftInput!) {
    approveAiPlanningDraft(input: $input) { draftId taskIds alreadyApproved }
  }`;
  const approved = await gql(approvalMutation, { input: approvalInput });
  assert.equal(approved.approveAiPlanningDraft.alreadyApproved, false);
  assert.ok(approved.approveAiPlanningDraft.taskIds.length > 0);
  const replayed = await gql(approvalMutation, { input: approvalInput });
  assert.equal(replayed.approveAiPlanningDraft.alreadyApproved, true);
  assert.deepEqual(
    replayed.approveAiPlanningDraft.taskIds,
    approved.approveAiPlanningDraft.taskIds,
  );

  for (const taskId of approved.approveAiPlanningDraft.taskIds) {
    const result = await gql(
      `query ($organizationId: ID!, $taskId: ID!) {
        task(organizationId: $organizationId, taskId: $taskId) {
          id organizationId projectId title
        }
      }`,
      { organizationId: primary.organizationId, taskId },
    );
    assert.equal(result.task.organizationId, primary.organizationId);
    assert.equal(result.task.projectId, projectId);
    assert.ok(result.task.title.length > 0);
  }
  console.log("PASS approval replay and task creation/readback");

  const firstTaskId = approved.approveAiPlanningDraft.taskIds[0];
  const secondary = await createIdentity("isolation");
  await expectRejected(
    `query ($organizationId: ID!, $draftId: ID!) {
      aiPlanningDraft(organizationId: $organizationId, draftId: $draftId) { id }
    }`,
    { organizationId: primary.organizationId, draftId },
  );
  await expectRejected(
    `query ($organizationId: ID!, $taskId: ID!) {
      task(organizationId: $organizationId, taskId: $taskId) { id }
    }`,
    { organizationId: primary.organizationId, taskId: firstTaskId },
  );
  assert.notEqual(secondary.organizationId, primary.organizationId);
  console.log("PASS tenant isolation for plans and created tasks");
}

try {
  if (mode === "cancel") await verifyCancellation();
  else if (mode === "lifecycle") await verifyLifecycle();
  else if (mode === "refinements") await verifyRefinementsAndApproval();
  else {
    throw new Error(
      "usage: node verify-ai-lifecycle.mjs <cancel|lifecycle|refinements>",
    );
  }
} finally {
  for (const refreshToken of refreshTokens) {
    try {
      await gql(
        `mutation ($input: RefreshTokenInput!) { logout(input: $input) }`,
        { input: { refreshToken } },
      );
    } catch {
      // Synthetic refresh tokens expire naturally; never print them.
    }
  }
}
