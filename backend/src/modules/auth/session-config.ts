export class JwtConfigurationError extends Error {}

export function requireJwtSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.JWT_SECRET;
  if (
    !secret ||
    secret.trim().length < 32 ||
    /^REPLACE_/i.test(secret.trim())
  ) {
    throw new JwtConfigurationError(
      'Configure a private JWT_SECRET of at least 32 characters.',
    );
  }
  return secret;
}
