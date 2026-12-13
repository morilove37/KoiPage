import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import { takePendingScanRoots } from '@/features/scan/pendingScan';

export function useLibraryImport(folderPage: boolean, location: ReturnType<typeof useLocation>, navigate: ReturnType<typeof useNavigate>) {
  const [scanOpen, setScanOpen] = useState(false);
  // Both extracted folders and files dropped on Home reuse the import review.
  const [pendingScanPaths, setPendingScanPaths] = useState<string[] | null>(null);
  useEffect(() => {
    const roots = takePendingScanRoots();
    if (roots !== null) {
      setPendingScanPaths(roots);
      setScanOpen(true);
    }
  }, []);
  useEffect(() => {
    const paths: unknown = location.state?.scanPaths;
    if (folderPage || !Array.isArray(paths)) return;
    setPendingScanPaths(paths.filter((path): path is string => typeof path === 'string' && Boolean(path.trim())));
    setScanOpen(true);
    navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true });
  }, [folderPage, location, navigate]);
  return { scanOpen, setScanOpen, pendingScanPaths, setPendingScanPaths };
}
