// Food log stored on the phone in IndexedDB. Nothing leaves the device except the photo sent for analysis.
const DB_NAME = "macrosnap";
const STORE = "entries";
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const store = req.result.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("day", "day");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function run(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function entriesForDay(day) {
  const list = await run("readonly", (s) => s.index("day").getAll(day));
  return list.sort((a, b) => a.time - b.time);
}

export const allEntries = () => run("readonly", (s) => s.getAll());
export const putEntry = (entry) => run("readwrite", (s) => s.put(entry));
export const deleteEntry = (id) => run("readwrite", (s) => s.delete(id));
export const clearEntries = () => run("readwrite", (s) => s.clear());

export async function putMany(entries) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, "readwrite");
    const s = t.objectStore(STORE);
    for (const e of entries) s.put(e);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

export const getEntry = (id) => run("readonly", (s) => s.get(id));
