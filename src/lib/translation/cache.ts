/**
 * 译文持久缓存：内存 LRU + IndexedDB 两级。
 * 缓存失败（如隐私模式禁用 IndexedDB）永远不能影响翻译主流程，所有后端错误都被吞掉。
 */

export interface CacheBackend {
  getMany(keys: string[]): Promise<Map<string, string>>;
  setMany(entries: Array<[string, string]>): Promise<void>;
  clear(): Promise<void>;
}

/** cyrb53：快速 53 位字符串哈希，用于缩短缓存键（非加密用途） */
export function hashText(input: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** 缓存键 = 作用域哈希 + 原文哈希 + 原文长度（长度进一步降低碰撞概率） */
export function buildCacheKey(scope: string, text: string): string {
  return `${hashText(scope)}:${hashText(text)}:${text.length}`;
}

export class MemoryCacheBackend implements CacheBackend {
  private readonly store = new Map<string, string>();

  async getMany(keys: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const key of keys) {
      const value = this.store.get(key);
      if (value !== undefined) out.set(key, value);
    }
    return out;
  }

  async setMany(entries: Array<[string, string]>): Promise<void> {
    for (const [key, value] of entries) this.store.set(key, value);
  }

  async clear(): Promise<void> {
    this.store.clear();
  }
}

const DB_NAME = 'juxta-translation-cache';
const STORE_NAME = 'entries';
const DB_VERSION = 1;

interface CacheRecord {
  k: string;
  v: string;
  /** 最近写入时间，用于淘汰 */
  t: number;
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export class IndexedDbCacheBackend implements CacheBackend {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private writesSincePrune = 0;

  constructor(private readonly maxEntries = 50_000) {}

  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: 'k' });
            store.createIndex('t', 't');
          }
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onclose = () => {
            this.dbPromise = null;
          };
          db.onversionchange = () => {
            db.close();
            this.dbPromise = null;
          };
          resolve(db);
        };
        request.onerror = () => reject(request.error);
      }).catch((err) => {
        this.dbPromise = null;
        throw err;
      });
    }
    return this.dbPromise;
  }

  async getMany(keys: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (keys.length === 0) return out;
    const db = await this.open();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const records = await Promise.all(
      keys.map((key) => requestToPromise(store.get(key) as IDBRequest<CacheRecord | undefined>)),
    );
    records.forEach((record) => {
      if (record) out.set(record.k, record.v);
    });
    return out;
  }

  async setMany(entries: Array<[string, string]>): Promise<void> {
    if (entries.length === 0) return;
    const db = await this.open();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const now = Date.now();
    for (const [k, v] of entries) {
      store.put({ k, v, t: now } satisfies CacheRecord);
    }
    await transactionDone(tx);

    this.writesSincePrune += entries.length;
    // MV3 SW 可能频繁休眠导致计数清零，同时加入 2% 概率抽查确保长期容量上限生效
    if (this.writesSincePrune >= 200 || Math.random() < 0.02) {
      this.writesSincePrune = 0;
      await this.prune(db);
    }
  }

  async clear(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    await transactionDone(tx);
  }

  /** 超出容量时按写入时间删除最旧的 10% */
  private async prune(db: IDBDatabase): Promise<void> {
    const countTx = db.transaction(STORE_NAME, 'readonly');
    const count = await requestToPromise(countTx.objectStore(STORE_NAME).count());
    if (count <= this.maxEntries) return;

    let toDelete = count - Math.floor(this.maxEntries * 0.9);
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const cursorRequest = tx.objectStore(STORE_NAME).index('t').openCursor();
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor || toDelete <= 0) return;
      cursor.delete();
      toDelete--;
      cursor.continue();
    };
    await transactionDone(tx);
  }
}

/** 内存 LRU 在前、持久后端在后；后端出错时降级为纯内存缓存 */
export class TieredTranslationCache {
  private readonly memory = new Map<string, string>();

  constructor(
    private readonly backend: CacheBackend | null,
    private readonly memoryLimit = 3_000,
  ) {}

  async getMany(keys: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const missing: string[] = [];
    for (const key of keys) {
      const value = this.memory.get(key);
      if (value !== undefined) {
        this.touch(key, value);
        out.set(key, value);
      } else {
        missing.push(key);
      }
    }
    if (missing.length === 0 || !this.backend) return out;

    try {
      const fromBackend = await this.backend.getMany(missing);
      for (const [key, value] of fromBackend) {
        this.touch(key, value);
        out.set(key, value);
      }
    } catch {
      // 持久缓存不可用时静默降级
    }
    return out;
  }

  async setMany(entries: Array<[string, string]>): Promise<void> {
    const valid = entries.filter(([, value]) => value.trim().length > 0);
    for (const [key, value] of valid) this.touch(key, value);
    if (!this.backend || valid.length === 0) return;
    try {
      await this.backend.setMany(valid);
    } catch {
      // 忽略写入失败
    }
  }

  async clear(): Promise<void> {
    this.memory.clear();
    try {
      await this.backend?.clear();
    } catch {
      // 忽略
    }
  }

  private touch(key: string, value: string): void {
    this.memory.delete(key);
    this.memory.set(key, value);
    if (this.memory.size > this.memoryLimit) {
      const oldest = this.memory.keys().next().value;
      if (oldest !== undefined) this.memory.delete(oldest);
    }
  }
}
