'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, getMyWhoami } from '@memo/api-client';
import { type MediaPurpose, uploadLibraryFile } from './mediaLibraryApi';

const MAX_FILES = 20;
const MAX_SIZE = 20 * 1024 * 1024;
const PARALLEL_UPLOADS = 2;

type UploadStatus = 'queued' | 'sending' | 'done' | 'failed';

export interface LibraryUpload {
  id: string;
  file: File;
  folderId: string;
  status: UploadStatus;
  progress: number;
  error?: string;
  retry?: boolean;
  replace?: boolean;
}

export function useLibraryUploads(purpose: MediaPurpose, userId: string | null, onUploaded: (folderId: string) => void) {
  const [uploads, setUploads] = useState<LibraryUpload[]>([]);
  const [paused, setPaused] = useState(false);
  const pauseRef = useRef(false);
  const active = useRef(new Map<string, AbortController>());
  const identity = useRef(userId);

  useEffect(() => {
    const requests = active.current;
    return () => {
      const running = Array.from(requests.values());
      requests.clear();
      running.forEach((request) => request.abort());
    };
  }, []);

  useEffect(() => {
    if (identity.current === userId) return;
    identity.current = userId;
    const running = Array.from(active.current.values());
    active.current.clear();
    running.forEach((request) => request.abort());
    pauseRef.current = false;
    setPaused(false);
    setUploads([]);
  }, [userId]);

  function enqueue(files: File[], folderId: string, replacingId?: string): string | null {
    if (!userId || !files.length) return null;
    if (files.length > MAX_FILES) return 'Можно загрузить до 20 файлов за один выбор.';

    const next = files.map((file): LibraryUpload => {
      const item: LibraryUpload = {
        file,
        folderId,
        id: crypto.randomUUID(),
        progress: 0,
        status: 'queued',
      };
      if (file.size > MAX_SIZE) {
        return { ...item, status: 'failed', error: 'Файл превышает 20 МБ', replace: true };
      }
      return item;
    });
    setUploads((items) => [...items.filter((item) => item.id !== replacingId), ...next]);
    return null;
  }

  const updateUpload = useCallback((id: string, changes: Partial<LibraryUpload>) => {
    setUploads((items) => items.map((item) => item.id === id ? { ...item, ...changes } : item));
  }, []);

  useEffect(() => {
    if (pauseRef.current || !userId) return;
    const capacity = PARALLEL_UPLOADS - active.current.size;
    const next = uploads.filter((item) => item.status === 'queued' && !active.current.has(item.id));
    for (const item of next.slice(0, capacity)) {
      const controller = new AbortController();
      active.current.set(item.id, controller);
      updateUpload(item.id, { status: 'sending' });
      void uploadLibraryFile(
        purpose, item.folderId, item.id, item.file, controller.signal,
        (progress) => {
          if (active.current.get(item.id) === controller) updateUpload(item.id, { progress });
        },
      ).then(() => {
        if (active.current.get(item.id) !== controller) return;
        active.current.delete(item.id);
        updateUpload(item.id, { status: 'done', progress: 100 });
        onUploaded(item.folderId);
      }).catch((error: unknown) => {
        if (active.current.get(item.id) !== controller) return;
        active.current.delete(item.id);
        const status = error instanceof ApiError ? error.status : 503;
        if (status === 401) {
          pauseRef.current = true;
          setPaused(true);
        }
        const retry = status === 401 || status >= 500 || (
          error instanceof ApiError && error.code === 'photo_upload_in_progress'
        );
        const replace = [413, 415, 422].includes(status);
        const message = status === 401
          ? 'Войдите снова, чтобы продолжить'
          : error instanceof Error ? error.message : 'Не удалось загрузить файл';
        updateUpload(item.id, { status: 'failed', error: message, retry, replace });
      });
    }
  }, [onUploaded, purpose, updateUpload, uploads, userId]);

  async function retry(item: LibraryUpload) {
    if (pauseRef.current) {
      const session = await getMyWhoami().catch(() => null);
      if (!session) return;
      if (session.id !== userId) {
        const running = Array.from(active.current.values());
        active.current.clear();
        running.forEach((request) => request.abort());
        setUploads([]);
        return;
      }
      if (!session.roles.includes('admin') && (purpose === 'painting' || !session.roles.includes('master'))) return;
      pauseRef.current = false;
      setPaused(false);
    }
    setUploads((items) => {
      const pending = items.find(({ id, status }) => id === item.id && status === 'failed');
      if (!pending) return items;
      return [
        ...items.filter(({ id }) => id !== item.id),
        { ...pending, status: 'queued', progress: 0, error: undefined, retry: false },
      ];
    });
  }

  return { uploads, enqueue, retry, paused };
}
