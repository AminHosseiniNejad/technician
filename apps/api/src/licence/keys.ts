/**
 * v0.18 public keys that may sign licence files (raw 32-byte Ed25519, base64). Built into the code on purpose: a key
 * from configuration would let anyone who runs the server sign their own licence. Add a key with
 * `npm run licence -- keygen`; keep old keys while licences signed with them are still in use.
 */
export const LICENCE_KEYS: readonly { id: string; publicKey: string }[] = [
  // LogiPulse licence key 2026 (private key held by LogiPulse, outside the repository)
  { id: '97848c4b', publicKey: 'J/aK1tu8uPHQSSGsXoA0Jmqw+lPfHjFZp5P7svTrAxg=' },
];
