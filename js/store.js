// Photos added on the device are kept in IndexedDB (falls back to memory).
const DB = 'puzzle-play', ST = 'images';
let mem = null;

function open() {
  return new Promise((res, rej) => {
    if (!('indexedDB' in window)) return rej(new Error('no idb'));
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(ST, { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(ST, mode);
    const out = fn(t.objectStore(ST));
    t.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    t.onerror = () => rej(t.error);
  });
}

export async function listImages() {
  try { return (await tx('readonly', s => s.getAll())) || []; }
  catch { mem = mem || []; return mem; }
}
export async function addImage(rec) {
  try { await tx('readwrite', s => s.put(rec)); navigator.storage?.persist?.(); }
  catch { mem = mem || []; mem.push(rec); }
}
export async function deleteImage(id) {
  try { await tx('readwrite', s => s.delete(id)); }
  catch { mem = (mem || []).filter(r => r.id !== id); }
}
