"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => {};
const getSnapshot = () => true;
const getServerSnapshot = () => false;

// Keep the server and first hydration render identical before showing saved data.
export function useClientReady() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
