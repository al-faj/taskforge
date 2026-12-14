import { describe, expect, it } from 'vitest';
import { permissionsMatch } from './github-permissions.js';

const repositoryPermissions = {
  contents: 'read',
  metadata: 'read',
  pull_requests: 'read',
};

describe('GitHub account-specific permissions', () => {
  it('accepts actual personal installation permissions', () => {
    expect(permissionsMatch('User', repositoryPermissions)).toBe(true);
  });

  it('accepts approved read-only membership metadata', () => {
    expect(permissionsMatch('User', {
      ...repositoryPermissions, members: 'read',
    })).toBe(true);
  });

  it('requires membership permission for organizations', () => {
    expect(permissionsMatch('Organization', repositoryPermissions))
      .toBe(false);
  });

  it('accepts approved organization permissions', () => {
    expect(permissionsMatch('Organization', {
      ...repositoryPermissions, members: 'read',
    })).toBe(true);
  });

  it('rejects write permissions', () => {
    expect(permissionsMatch('User', {
      ...repositoryPermissions, contents: 'write',
    })).toBe(false);
  });

  it('rejects membership write permissions', () => {
    expect(permissionsMatch('User', {
      ...repositoryPermissions, members: 'write',
    })).toBe(false);
  });

  it('rejects unexpected permissions', () => {
    expect(permissionsMatch('User', {
      ...repositoryPermissions, administration: 'read',
    })).toBe(false);
  });

  it('rejects missing repository permissions', () => {
    expect(permissionsMatch('User', {
      contents: 'read', metadata: 'read',
    })).toBe(false);
  });

  it('rejects unknown account types', () => {
    expect(permissionsMatch('Unknown', repositoryPermissions))
      .toBe(false);
  });
});
