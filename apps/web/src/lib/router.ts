import { useEffect, useState } from 'react';

/** Minimal hash router (no dependency): `#/c/<companyId>/<section>/<id?>`. */
export function useHashPath(): string[] {
  const read = () => window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const [path, setPath] = useState<string[]>(read);
  useEffect(() => {
    const onChange = () => {
      setPath(read());
    };
    window.addEventListener('hashchange', onChange);
    return () => {
      window.removeEventListener('hashchange', onChange);
    };
  }, []);
  return path;
}

export function navigate(path: string): void {
  window.location.hash = path.startsWith('/') ? path : `/${path}`;
}

/** Route name and query of the current hash, e.g. `#/reset?token=x` → ['reset', {token}]. */
export function hashRoute(): { name: string; query: URLSearchParams } {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [path = '', query = ''] = raw.split('?');
  return { name: path.split('/')[0] ?? '', query: new URLSearchParams(query) };
}
