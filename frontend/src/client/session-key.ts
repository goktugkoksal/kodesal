// The session key pair of a rental. It is generated in this browser and kept
// in this browser's localStorage, filed under the lock transaction, so a
// reload does not end the session. No request carries the secret half: only
// the signatures made with it leave the page.

export type StoredSessionKey = {
  publicKey: string;
  secretKey: string;
  listingId: string;
  /** The Steam game picked before renting, if one was: the machine starts it after the Steam sign-in. */
  game?: { appId: number; name: string };
};

const slot = (lockTxHash: string) => `cafe.session.${lockTxHash}`;

export function saveSessionKey(lockTxHash: string, key: StoredSessionKey): void {
  localStorage.setItem(slot(lockTxHash), JSON.stringify(key));
}

export function readSessionKey(lockTxHash: string): StoredSessionKey | undefined {
  const stored = localStorage.getItem(slot(lockTxHash));
  return stored === null ? undefined : (JSON.parse(stored) as StoredSessionKey);
}

export function forgetSessionKey(lockTxHash: string): void {
  localStorage.removeItem(slot(lockTxHash));
}

/**
 * The locks this browser holds a session key for, for the "My sessions"
 * page. Only what identifies them: the keys themselves stay where they are.
 */
export function storedSessions(
  storage: Pick<Storage, "length" | "key" | "getItem">,
): { lockTxHash: string; listingId: string }[] {
  const found: { lockTxHash: string; listingId: string }[] = [];
  for (let index = 0; index < storage.length; index++) {
    const match = /^cafe\.session\.([0-9a-f]{64})$/.exec(storage.key(index) ?? "");
    if (!match) continue;
    try {
      const stored = JSON.parse(storage.getItem(match[0]) ?? "") as Partial<StoredSessionKey>;
      if (typeof stored.secretKey === "string" && typeof stored.listingId === "string") {
        found.push({ lockTxHash: match[1], listingId: stored.listingId });
      }
    } catch {
      // Not something this site stored.
    }
  }
  return found;
}
