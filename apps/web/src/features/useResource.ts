import { useEffect, useState } from "react";

// Only the latest mounted request may publish a result. Never retain stale access on retry.
export function useResource<T>(load: () => Promise<T>, revision = 0) {
  const [state, set] = useState<{ data?: T; failure?: unknown }>({});
  useEffect(() => {
    let current = true;
    set({});
    load().then(
      (data) => {
        if (current) set({ data });
      },
      (failure) => {
        if (current) set({ failure });
      },
    );
    return () => {
      current = false;
    };
  }, [load, revision]);
  return state;
}
