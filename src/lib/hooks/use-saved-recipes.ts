"use client";

import { useState, useCallback } from "react";
import { useClientReady } from "./use-client-ready";
import { track } from "@vercel/analytics";

const STORAGE_KEY = "magic_meal_saved_recipes";

const EMPTY_SAVED_IDS: string[] = [];

function loadSavedIds(): string[] {
  if (typeof window === "undefined") return EMPTY_SAVED_IDS;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) return JSON.parse(stored);
  } catch {
    // ignore parse errors
  }
  return EMPTY_SAVED_IDS;
}

export function useSavedRecipes() {
  const isClient = useClientReady();
  const [storedIds, setSavedIds] = useState<string[]>(loadSavedIds);
  const savedIds = isClient ? storedIds : EMPTY_SAVED_IDS;

  const toggleSave = useCallback((id: string) => {
    setSavedIds((prev) => {
      const isSaving = !prev.includes(id);
      const next = isSaving ? [...prev, id] : prev.filter((x) => x !== id);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      if (isSaving) track("recipe_saved", { recipeId: id });
      return next;
    });
  }, []);

  const isSaved = useCallback(
    (id: string) => savedIds.includes(id),
    [savedIds]
  );

  return { savedIds, toggleSave, isSaved };
}
