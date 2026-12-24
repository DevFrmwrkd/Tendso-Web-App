import { createClerkTokenCache } from '../lib/clerkTokenCache';

const CLIENT_TOKEN_KEY = '__clerk_client_jwt';

function setup(saved: string | null = null) {
  const storage = {
    getItemAsync: jest.fn(async () => saved),
    setItemAsync: jest.fn(async () => {}),
    deleteItemAsync: jest.fn(async () => {}),
  };
  return { storage, cache: createClerkTokenCache(storage) };
}

afterEach(() => jest.restoreAllMocks());

it('keeps a restored Clerk client token when later SecureStore reads are unavailable', async () => {
  const { storage, cache } = setup('saved-client');

  expect(await cache.getToken(CLIENT_TOKEN_KEY)).toBe('saved-client');
  storage.getItemAsync.mockRejectedValue(new Error('SecureStore unavailable'));

  expect(await cache.getToken(CLIENT_TOKEN_KEY)).toBe('saved-client');
  expect(storage.getItemAsync).toHaveBeenCalledTimes(1);
});

it('retries SecureStore after a read fails or finds no token', async () => {
  const { storage, cache } = setup();
  storage.getItemAsync.mockRejectedValueOnce(new Error('SecureStore unavailable'));

  expect(await cache.getToken(CLIENT_TOKEN_KEY)).toBeNull();
  expect(await cache.getToken(CLIENT_TOKEN_KEY)).toBeNull();
  storage.getItemAsync.mockResolvedValueOnce('restored-client');

  expect(await cache.getToken(CLIENT_TOKEN_KEY)).toBe('restored-client');
  expect(storage.getItemAsync).toHaveBeenCalledTimes(3);
});

it('keeps the new Clerk client token for verification when writing to SecureStore fails', async () => {
  const { storage, cache } = setup('previous-client');
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  storage.setItemAsync.mockRejectedValueOnce(new Error('SecureStore unavailable'));

  expect(await cache.getToken(CLIENT_TOKEN_KEY)).toBe('previous-client');
  await cache.saveToken(CLIENT_TOKEN_KEY, 'signup-client');

  expect(await cache.getToken(CLIENT_TOKEN_KEY)).toBe('signup-client');
  expect(storage.getItemAsync).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledTimes(1);
});

it('prefers a new token over an older SecureStore read that completes later', async () => {
  const { storage, cache } = setup();
  let finishRead!: (value: string) => void;
  storage.getItemAsync.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));

  const pendingRead = cache.getToken(CLIENT_TOKEN_KEY);
  await cache.saveToken(CLIENT_TOKEN_KEY, 'signup-client');
  finishRead('previous-client');

  expect(await pendingRead).toBe('signup-client');
});

it('keeps a cleared token over an older SecureStore read that completes later', async () => {
  const { storage, cache } = setup();
  let finishRead!: (value: string) => void;
  storage.getItemAsync.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));

  const pendingRead = cache.getToken(CLIENT_TOKEN_KEY);
  await cache.clearToken(CLIENT_TOKEN_KEY);
  finishRead('previous-client');

  expect(await pendingRead).toBeNull();
  expect(await cache.getToken(CLIENT_TOKEN_KEY)).toBeNull();
  expect(storage.getItemAsync).toHaveBeenCalledTimes(1);
});

it('queues a clear after an in-flight write and keeps a failed deletion cleared in memory', async () => {
  const { storage, cache } = setup('previous-client');
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  let finishWrite!: () => void;
  storage.setItemAsync.mockImplementationOnce(() => new Promise(resolve => { finishWrite = resolve; }));
  storage.deleteItemAsync.mockRejectedValueOnce(new Error('SecureStore unavailable'));

  const save = cache.saveToken(CLIENT_TOKEN_KEY, 'signup-client');
  const clear = cache.clearToken(CLIENT_TOKEN_KEY);

  expect(await cache.getToken(CLIENT_TOKEN_KEY)).toBeNull();
  expect(storage.deleteItemAsync).not.toHaveBeenCalled();
  finishWrite();
  await Promise.all([save, clear]);

  expect(storage.deleteItemAsync).toHaveBeenCalledWith(CLIENT_TOKEN_KEY);
  expect(await cache.getToken(CLIENT_TOKEN_KEY)).toBeNull();
  expect(storage.getItemAsync).not.toHaveBeenCalled();
});
