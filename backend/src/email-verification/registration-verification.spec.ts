import { describe, expect, it, vi } from 'vitest';
import { AuthResolver } from '../auth/auth.resolver.js';

const account = {
  id: 'synthetic-user',
  email: 'user@example.invalid',
  name: 'Synthetic User',
};

const input = {
  name: account.name,
  email: account.email,
  password: 'SyntheticPassword123!',
  organizationName: 'Synthetic Workspace',
};

const invitationInput = {
  name: input.name,
  email: input.email,
  password: input.password,
  invitationToken: 'synthetic-invitation-token',
};

function setup() {
  const auth = {
    register: vi.fn().mockResolvedValue(account),
    registerWithInvitation: vi.fn().mockResolvedValue(account),
  };

  const queue = {
    request: vi.fn().mockResolvedValue(true),
  };

  const resolver = new AuthResolver(
    auth as unknown as ConstructorParameters<typeof AuthResolver>[0],
    queue as unknown as ConstructorParameters<typeof AuthResolver>[1],
  );

  return { resolver, auth, queue };
}

describe('Registration email verification', () => {
  it('enqueues email after successful signup', async () => {
    const { resolver, auth, queue } = setup();

    expect(await resolver.register(input)).toEqual(account);

    expect(auth.register).toHaveBeenCalledWith(input);
    expect(queue.request).toHaveBeenCalledWith(account.email);
  });

  it('also enqueues email for invitation signup', async () => {
    const { resolver, auth, queue } = setup();

    expect(await resolver.registerWithInvitation(
      invitationInput,
    )).toEqual(account);

    expect(auth.registerWithInvitation)
      .toHaveBeenCalledWith(invitationInput);

    expect(queue.request).toHaveBeenCalledWith(account.email);
  });

  it('does not enqueue email when registration fails', async () => {
    const { resolver, auth, queue } = setup();

    auth.register.mockRejectedValue(
      new Error('Synthetic registration failure'),
    );

    await expect(resolver.register(input)).rejects.toThrow();

    expect(queue.request).not.toHaveBeenCalled();
  });

  it('preserves successful registration during queue failure', async () => {
    const { resolver, queue } = setup();

    queue.request.mockRejectedValue(
      new Error('Synthetic queue failure'),
    );

    expect(await resolver.register(input)).toEqual(account);
  });

  it('preserves invitation signup during queue failure', async () => {
    const { resolver, queue } = setup();

    queue.request.mockRejectedValue(
      new Error('Synthetic queue failure'),
    );

    expect(await resolver.registerWithInvitation(
      invitationInput,
    )).toEqual(account);
  });
});
