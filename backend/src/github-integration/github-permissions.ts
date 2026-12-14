const REPOSITORY_PERMISSIONS: Record<string, string> = {
  contents: 'read',
  metadata: 'read',
  pull_requests: 'read',
};

export function permissionsMatch(
  accountType: string,
  permissions: Record<string, string>,
): boolean {
  if (accountType !== 'User' && accountType !== 'Organization') {
    return false;
  }

  const expected = {
    ...REPOSITORY_PERMISSIONS,
    ...(accountType === 'Organization' ||
    Object.prototype.hasOwnProperty.call(permissions, 'members')
      ? { members: 'read' }
      : {}),
  };

  return (
    Object.keys(permissions).length === Object.keys(expected).length &&
    Object.entries(expected).every(
      ([key, value]) =>
        Object.prototype.hasOwnProperty.call(permissions, key) &&
        permissions[key] === value,
    )
  );
}
