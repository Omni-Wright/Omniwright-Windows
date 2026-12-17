export function verifyRelease(
  bytes: Uint8Array,
  receipt: unknown,
  policy: unknown,
): Promise<{ id: string; version: string; keyId: string; sha256: string }>;
