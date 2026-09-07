export interface SessionStorage {
  getItem: (key: string) => Promise<string | null>;
  setItem: (key: string, value: string) => Promise<void>;
  removeItem: (key: string) => Promise<void>;
}

interface WebStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

/** Storage failures propagate: claiming a persisted or removed session would be misleading. */
export function createWebSessionStorage(storage: () => WebStorage): SessionStorage {
  return {
    getItem: (key) => Promise.resolve().then(() => storage().getItem(key)),
    setItem: (key, value) => Promise.resolve().then(() => storage().setItem(key, value)),
    removeItem: (key) => Promise.resolve().then(() => storage().removeItem(key)),
  };
}

export function createNativeSessionStorage(storage: {
  getItemAsync: (key: string) => Promise<string | null>;
  setItemAsync: (key: string, value: string) => Promise<void>;
  deleteItemAsync: (key: string) => Promise<void>;
}): SessionStorage {
  return {
    getItem: (key) => storage.getItemAsync(key),
    setItem: (key, value) => storage.setItemAsync(key, value),
    removeItem: (key) => storage.deleteItemAsync(key),
  };
}
