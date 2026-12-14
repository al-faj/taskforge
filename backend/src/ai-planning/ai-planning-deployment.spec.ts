import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

function repositoryFile(path: string): string {
  return readFileSync(resolve(process.cwd(), '..', path), 'utf8');
}

describe('n8n production deployment artifacts', () => {
  it('keeps the versioned workflow inactive and credential-free', () => {
    const source = repositoryFile('n8n/workflows/taskforge-ai-planner.v1.json');
    const workflow = JSON.parse(source) as {
      active: boolean;
      nodes: Array<{
        name: string;
        credentials?: unknown;
        retryOnFail?: boolean;
        parameters: Record<string, unknown>;
      }>;
      settings: Record<string, unknown>;
    };

    expect(workflow.active).toBe(false);
    expect(workflow.nodes).toHaveLength(7);
    expect(workflow.nodes.every((node) => node.credentials === undefined)).toBe(
      true,
    );
    expect(source).not.toMatch(
      /AI_N8N_(?:HMAC|INTERNAL_VERIFY|WEBHOOK_AUTH)_SECRET|x-goog-api-key["']?\s*:\s*["'][^"']+/,
    );
    expect(
      workflow.nodes.find((node) => node.name === 'Generate Plan')?.retryOnFail,
    ).toBe(false);
    const buildRequest = workflow.nodes.find(
      (node) => node.name === 'Build Gemini Request',
    )?.parameters.jsCode;
    expect(buildRequest).toEqual(expect.any(String));
    expect(buildRequest).toContain('responseJsonSchema');
    expect(buildRequest).toContain('additionalProperties:false');
    expect(buildRequest).toContain('minItems:1,items:rootTaskSchema');
    expect(buildRequest).toContain('Maximum 10 roots, 5 subtasks per root');
    expect(buildRequest).toContain('60 checklist items total and 20 dependencies');
    expect(buildRequest).not.toContain('maxItems:');
    expect(buildRequest).toContain("required:['schemaVersion','tasks','dependencies']");
    expect(workflow.settings).toMatchObject({
      saveDataErrorExecution: 'none',
      saveDataSuccessExecution: 'none',
      saveExecutionProgress: false,
      executionTimeout: 45,
    });
  });

  it('keeps n8n and the verifier off published host ports', () => {
    const compose = repositoryFile('deploy/n8n/compose.production.yml');
    const verifierBlock = compose
      .split('\n  ai-verifier:')[1]!
      .split('\n  n8n:')[0]!;
    const n8nBlock = compose.split('\n  n8n:')[1]!.split('\nnetworks:')[0]!;
    const runnerBlock = compose
      .split('\n  n8n-runner:')[1]!
      .split('\n  n8n-postgres:')[0]!;
    const n8nPostgresBlock = compose
      .split('\n  n8n-postgres:')[1]!
      .split('\nnetworks:')[0]!;

    expect(verifierBlock).not.toMatch(/\n\s+ports:/);
    expect(n8nBlock).not.toMatch(/\n\s+ports:/);
    expect(runnerBlock).not.toMatch(/\n\s+ports:/);
    expect(n8nPostgresBlock).not.toMatch(/\n\s+ports:/);
    expect(verifierBlock).not.toContain('JWT_ACCESS_SECRET');
    expect(verifierBlock).not.toContain('AI_N8N_WEBHOOK_AUTH_SECRET');
    expect(n8nBlock).not.toContain('AI_N8N_HMAC_SECRET');
    expect(compose).toContain('verifier:\n    internal: true');
    expect(compose).not.toContain('AI_N8N_PRODUCTION_ENABLED: "true"');
    expect(compose).toContain('AI_N8N_PRODUCTION_ENABLED: ${AI_N8N_PRODUCTION_ENABLED:-false}');
    expect(compose).toContain('AI_N8N_GENERAL_PLANNING: ${AI_N8N_GENERAL_PLANNING:-false}');
    expect(verifierBlock).toContain('AI_N8N_VERIFIER_BIND_HOST: 10.45.0.10');
    expect(compose).toContain('AI_N8N_WEBHOOK_IP_ALLOWLIST: 10.44.0.10/32');
    expect(n8nBlock).not.toContain('taskforge_data:');
    expect(n8nBlock).toContain('n8n_db: {}');
    expect(n8nPostgresBlock).toContain('n8n_db: {}');
    expect(n8nPostgresBlock).not.toContain('taskforge_data:');
    expect(compose).toContain('n8n_db:\n    internal: true');
    expect(compose).toContain('runner:\n    internal: true');
    expect(n8nBlock).toContain('N8N_RUNNERS_MODE: external');
    expect(runnerBlock).toContain('user: "65532:65532"');
    expect(runnerBlock).toContain('read_only: true');
    expect(runnerBlock).toContain('cap_drop: ["ALL"]');
    expect(runnerBlock).toContain('no-new-privileges:true');
    expect(runnerBlock).not.toContain('N8N_ENCRYPTION_KEY');
    expect(runnerBlock).not.toContain('N8N_DATABASE_PASSWORD');
    expect(n8nBlock).toContain('EXECUTIONS_DATA_HARD_DELETE_BUFFER: "0"');
    expect(n8nBlock).toContain(
      'EXECUTIONS_DATA_PRUNE_HARD_DELETE_INTERVAL: "1"',
    );
  });

  it('mounts verification only in the dedicated process', () => {
    const publicApp = repositoryFile('backend/src/app.module.ts');
    const publicMain = repositoryFile('backend/src/main.ts');
    const verifierApp = repositoryFile(
      'backend/src/ai-planning/ai-planning-verifier-app.module.ts',
    );
    const verifierMain = repositoryFile('backend/src/verifier.ts');

    expect(publicApp).not.toContain('AiPlanningVerificationModule');
    expect(publicMain).not.toContain('AI_N8N_VERIFY_PATH');
    expect(verifierApp).toContain('AiPlanningVerificationModule');
    expect(verifierMain).toContain('AI_N8N_VERIFY_PATH');
  });
});
