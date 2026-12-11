import type { SiteRecipe } from '../shared/types';
import { idbReq, idbTxDone, openDb } from './db';

export async function putRecipe(recipe: SiteRecipe): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('recipes', 'readwrite');
  tx.objectStore('recipes').put(recipe);
  await idbTxDone(tx);
}

export async function putRecipes(recipes: SiteRecipe[]): Promise<void> {
  if (recipes.length === 0) return;
  const db = await openDb();
  const tx = db.transaction('recipes', 'readwrite');
  const store = tx.objectStore('recipes');
  for (const recipe of recipes) {
    store.put(recipe);
  }
  await idbTxDone(tx);
}

export async function getRecipe(id: string): Promise<SiteRecipe | null> {
  const db = await openDb();
  const tx = db.transaction('recipes', 'readonly');
  const value = await idbReq(tx.objectStore('recipes').get(id));
  await idbTxDone(tx);
  return (value as SiteRecipe | undefined) ?? null;
}

export async function getAllRecipes(): Promise<SiteRecipe[]> {
  const db = await openDb();
  const tx = db.transaction('recipes', 'readonly');
  const values = (await idbReq(tx.objectStore('recipes').getAll())) as SiteRecipe[];
  await idbTxDone(tx);
  return values.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function deleteRecipe(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('recipes', 'readwrite');
  tx.objectStore('recipes').delete(id);
  await idbTxDone(tx);
}

export async function clearRecipes(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('recipes', 'readwrite');
  tx.objectStore('recipes').clear();
  await idbTxDone(tx);
}
