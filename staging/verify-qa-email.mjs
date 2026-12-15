export async function verifyQaEmail(email, password, graphql) {
  if (!email.endsWith('@example.test')) {
    throw new Error('Refusing verification outside local QA accounts');
  }

  const search = new URLSearchParams({ query: `to:${email}` });

  for (let attempt = 0; attempt < 60; attempt++) {
    const response = await fetch(
      `http://127.0.0.1:8025/view/latest.txt?${search}`,
      { signal: AbortSignal.timeout(5000) }
    );

    if (response.ok) {
      const message = await response.text();
      const token = message.match(
        /\/verify-email#token=([a-f0-9]{64})/
      )?.[1];

      if (token) {
        const result = await graphql(
          'mutation($input:VerifyEmailInput!){verifyEmail(input:$input)}',
          { input: { token, password } }
        );

        if (result.verifyEmail !== true) {
          throw new Error('QA email verification rejected');
        }

        console.log('PASS: QA email verified through Mailpit.');
        return;
      }
    } else if (response.status !== 404) {
      throw new Error('Mailpit verification lookup failed');
    }

    await new Promise(resolve => setTimeout(resolve, 1000));
  }

  throw new Error('QA verification email did not arrive');
}
