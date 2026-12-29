import { useSyncExternalStore } from "react";

const listen = (onChange: () => void) => {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
};

/** Whether the browser has a connection. */
export const useOnline = () => useSyncExternalStore(listen, () => navigator.onLine);
