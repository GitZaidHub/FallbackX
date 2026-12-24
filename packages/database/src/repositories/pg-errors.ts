export function isPgUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false;
  }
  const directCode = 'code' in error ? error.code : undefined;
  if (directCode === '23505') {
    return true;
  }
  const cause = 'cause' in error ? error.cause : undefined;
  if (cause && typeof cause === 'object' && 'code' in cause && cause.code === '23505') {
    return true;
  }
  return false;
}
