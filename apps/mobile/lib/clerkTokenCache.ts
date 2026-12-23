type SecureTokenStorage = Pick<typeof import('expo-secure-store'),
  'getItemAsync' | 'setItemAsync' | 'deleteItemAsync'>;

export function createClerkTokenCache(storage: SecureTokenStorage) {
  const tokens = new Map<string, string | null>();
  let pendingWrite = Promise.resolve();

  function persist(write: () => Promise<void>, warning: string) {
    pendingWrite = pendingWrite.then(write).catch(() => console.warn(warning));
    return pendingWrite;
  }

  return {
    async getToken(key: string) {
      const token = tokens.get(key);
      if (token !== undefined) return token;

      let savedToken: string | null = null;
      try {
        savedToken = await storage.getItemAsync(key);
      } catch {
        // SecureStore can be temporarily unavailable. A current token still wins.
      }
      const latestToken = tokens.get(key);
      if (latestToken !== undefined) return latestToken;
      if (savedToken !== null) tokens.set(key, savedToken);
      return savedToken;
    },
    saveToken(key: string, value: string) {
      // Clerk needs this token on its next request even if secure persistence fails.
      tokens.set(key, value);
      return persist(() => storage.setItemAsync(key, value), 'Could not save the Clerk client token to SecureStore.');
    },
    clearToken(key: string) {
      // Keep a cleared value in memory so a failed deletion cannot revive it.
      tokens.set(key, null);
      return persist(() => storage.deleteItemAsync(key), 'Could not clear the Clerk client token from SecureStore.');
    },
  };
}
