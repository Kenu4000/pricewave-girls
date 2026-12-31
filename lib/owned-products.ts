export const OWNED_PRODUCTS_STORAGE_KEY = "pricewave:owned-products";
export const OWNED_PRODUCTS_CHANGED_EVENT = "pricewave:owned-products-changed";

export function parseOwnedIds(raw: string | null): number[] {
  try {
    const values: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(values)) return [];
    return [...new Set(values.filter((id): id is number => Number.isSafeInteger(id) && id > 0))];
  } catch {
    return [];
  }
}

/** Preserve the order of registration, newest first, without a history-style cap. */
export function setOwnedProduct(ids: number[], id: number, owned: boolean): number[] {
  if (!Number.isSafeInteger(id) || id <= 0) return ids;
  if (!owned) return ids.filter((value) => value !== id);
  return ids.includes(id) ? ids : [id, ...ids];
}

export function readOwnedIds(): number[] {
  return parseOwnedIds(window.localStorage.getItem(OWNED_PRODUCTS_STORAGE_KEY));
}

export function saveOwnedProduct(id: number, owned: boolean): number[] {
  const next = setOwnedProduct(readOwnedIds(), id, owned);
  window.localStorage.setItem(OWNED_PRODUCTS_STORAGE_KEY, JSON.stringify(next));
  window.dispatchEvent(new Event(OWNED_PRODUCTS_CHANGED_EVENT));
  return next;
}

/** Sync same-origin tabs and any controls on the current page. */
export function subscribeOwnedProducts(callback: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === OWNED_PRODUCTS_STORAGE_KEY || event.key === null) callback();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(OWNED_PRODUCTS_CHANGED_EVENT, callback);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(OWNED_PRODUCTS_CHANGED_EVENT, callback);
  };
}
