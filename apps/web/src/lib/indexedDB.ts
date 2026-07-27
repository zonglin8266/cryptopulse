/**
 * IndexedDB 存储工具
 * 用于存储大量数据（如回测结果），避免 localStorage 配额限制
 */

const DB_NAME = 'CryptoPulseDB';
const DB_VERSION = 1;

// Store 名称
export const STORES = {
  DEEP_SIM_STRATEGIES: 'deepSimStrategies',
  STRATEGY_LIBRARY: 'strategyLibrary',
} as const;

let dbInstance: IDBDatabase | null = null;

/**
 * 初始化数据库
 */
export async function initDB(): Promise<IDBDatabase> {
  if (dbInstance) return dbInstance;

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onerror = () => {
      console.error('IndexedDB 打开失败:', request.error);
      reject(request.error);
    };

    request.onsuccess = () => {
      dbInstance = request.result;
      resolve(dbInstance);
    };

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;

      // 创建深度模拟策略存储
      if (!db.objectStoreNames.contains(STORES.DEEP_SIM_STRATEGIES)) {
        db.createObjectStore(STORES.DEEP_SIM_STRATEGIES, { keyPath: 'id' });
      }

      // 创建策略库存储
      if (!db.objectStoreNames.contains(STORES.STRATEGY_LIBRARY)) {
        db.createObjectStore(STORES.STRATEGY_LIBRARY, { keyPath: 'id' });
      }
    };
  });
}

/**
 * 保存单个对象
 */
export async function saveItem<T extends { id: string }>(
  storeName: string,
  item: T
): Promise<void> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);
    const request = store.put(item);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
  });
}

/**
 * 批量保存对象
 */
export async function saveItems<T extends { id: string }>(
  storeName: string,
  items: T[]
): Promise<void> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);

    transaction.onerror = () => reject(transaction.error);
    transaction.oncomplete = () => resolve();

    for (const item of items) {
      store.put(item);
    }
  });
}

/**
 * 获取单个对象
 */
export async function getItem<T>(
  storeName: string,
  id: string
): Promise<T | undefined> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readonly');
    const store = transaction.objectStore(storeName);
    const request = store.get(id);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

/**
 * 获取所有对象
 */
export async function getAllItems<T>(storeName: string): Promise<T[]> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readonly');
    const store = transaction.objectStore(storeName);
    const request = store.getAll();

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result || []);
  });
}

/**
 * 删除单个对象
 */
export async function deleteItem(
  storeName: string,
  id: string
): Promise<void> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);
    const request = store.delete(id);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
  });
}

/**
 * 批量删除对象
 */
export async function deleteItems(
  storeName: string,
  ids: string[]
): Promise<void> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);

    transaction.onerror = () => reject(transaction.error);
    transaction.oncomplete = () => resolve();

    for (const id of ids) {
      store.delete(id);
    }
  });
}

/**
 * 清空存储
 */
export async function clearStore(storeName: string): Promise<void> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);
    const request = store.clear();

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
  });
}

/**
 * 替换所有数据（先清空再写入）
 */
export async function replaceAll<T extends { id: string }>(
  storeName: string,
  items: T[]
): Promise<void> {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite');
    const store = transaction.objectStore(storeName);

    transaction.onerror = () => reject(transaction.error);
    transaction.oncomplete = () => resolve();

    // 先清空
    store.clear();
    // 再写入
    for (const item of items) {
      store.put(item);
    }
  });
}
