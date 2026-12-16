import { useCallback, useEffect, useRef, useState } from 'react';
import { db } from '@/lib/db';
import { observeStudentStorage, readStudentCatalog } from '@/lib/studentCatalog';

type Catalog = Awaited<ReturnType<typeof readStudentCatalog>>;
const empty: Catalog = { access: undefined, courses: [], modules: [] };

export function useStudentCatalog() {
  const store = db;
  const [catalog, setCatalog] = useState<Catalog>(empty);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const request = useRef(0);

  const reload = useCallback(async () => {
    const id = ++request.current;
    try {
      const next = await readStudentCatalog(store);
      if (id === request.current && store === db) {
        setCatalog(next);
        setError(false);
      }
    } catch {
      if (id === request.current && store === db) {
        setCatalog(empty);
        setError(true);
      }
    } finally {
      if (id === request.current && store === db) setLoading(false);
    }
  }, [store]);

  useEffect(() => {
    const unsubscribe = observeStudentStorage(store, reload);
    return () => {
      request.current++;
      unsubscribe();
    };
  }, [reload, store]);
  return { ...catalog, loading, error, reload };
}
