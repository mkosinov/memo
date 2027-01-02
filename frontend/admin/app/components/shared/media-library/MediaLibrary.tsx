'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Folder, ImageOff } from 'lucide-react';
import type { MediaLibraryFile, MediaLibraryPage } from '@memo/api-client';
import { useAuth } from '@/contexts/AuthContext';
import { createLibraryFolder, libraryPreviewSrc, listLibrary, type MediaPurpose } from './mediaLibraryApi';
import { useLibraryUploads } from './useLibraryUploads';

const borderButton = 'rounded-lg border border-line px-3 py-2 text-sm disabled:opacity-50';
const primaryButton = 'rounded-lg bg-brand px-3 py-2 text-sm text-white disabled:opacity-50';

interface MediaLibraryProps {
  open: boolean;
  purpose: MediaPurpose;
  includeLegacy?: boolean;
  mode: 'single' | 'multiple';
  onSelect: (files: MediaLibraryFile[]) => void;
  onClose: () => void;
}

function Thumbnail({ file }: { file: MediaLibraryFile }) {
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  if (file.preview_url && !unavailable) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- защищённое превью требует cookie текущего сотрудника
      <img
        key={attempt}
        src={libraryPreviewSrc(file.preview_url)}
        alt=""
        loading="lazy"
        className="aspect-square w-full rounded-md bg-gray-50 object-cover"
        onError={() => setUnavailable(true)}
      />
    );
  }
  return (
    <div className="flex aspect-square flex-col items-center justify-center gap-1 rounded-md bg-gray-50 p-1 text-center text-xs">
      <ImageOff size={16} aria-hidden="true" />
      Превью недоступно
      {file.preview_url && (
        <button
          type="button"
          className="underline"
          aria-label={`Повторить загрузку превью ${file.name}`}
          onClick={() => {
            setAttempt((value) => value + 1);
            setUnavailable(false);
          }}
        >
          Повторить
        </button>
      )}
    </div>
  );
}

export function MediaLibrary({ open, purpose, includeLegacy = true, mode, onSelect, onClose }: MediaLibraryProps) {
  const { user } = useAuth();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const inputTarget = useRef<{ folderId: string; replacementId?: string } | null>(null);
  const titleId = useId();
  const [selected, setSelected] = useState<MediaLibraryFile[]>([]);
  const [folder, setFolder] = useState<string | null>(null);
  const [listing, setListing] = useState<MediaLibraryPage>();
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [folderName, setFolderName] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const shownFolder = useRef<string | null>(null);
  const radioName = useId();

  const refresh = useCallback((folderId: string) => {
    if (folderId !== shownFolder.current) return;
    setPage(1);
    setRevision((value) => value + 1);
  }, []);
  const { uploads, enqueue, retry, paused } = useLibraryUploads(purpose, user?.id ?? null, refresh);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) {
      element.showModal();
    } else if (!open && element.open) {
      element.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setFolderError(null);
    void listLibrary(purpose, folder, page, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      shownFolder.current = result.folder_id;
      setListing((previous) => page === 1 || previous?.folder_id !== result.folder_id
        ? result
        : { ...result, folders: [...previous.folders, ...result.folders], files: [...previous.files, ...result.files] });
    }).catch(() => {
      if (!controller.signal.aborted) setFolderError('Не удалось открыть папку');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [open, purpose, folder, page, revision]);

  function navigate(folderId: string) {
    if (shownFolder.current === folderId) return;
    shownFolder.current = null;
    setListing(undefined);
    setFolder(folderId);
    setPage(1);
    setFolderName(null);
    setCreateError(null);
  }

  function close() {
    setSelected([]);
    onClose();
  }

  function choose() {
    if (!selected.length) return;
    onSelect(selected);
    close();
  }

  function toggle(file: MediaLibraryFile) {
    setSelected((previous) => {
      if (mode === 'single') return [file];
      return previous.some(({ id }) => id === file.id)
        ? previous.filter(({ id }) => id !== file.id)
        : [...previous, file];
    });
  }

  function browseFiles(folderId: string, replacementId?: string) {
    inputTarget.current = { folderId, replacementId };
    if (input.current) {
      input.current.multiple = replacementId === undefined;
      input.current.click();
    }
  }

  async function addFolder() {
    if (!listing || !folderName?.trim()) return;
    const folderId = listing.folder_id;
    setCreating(true);
    setCreateError(null);
    try {
      await createLibraryFolder(purpose, folderId, folderName.trim());
      setFolderName(null);
      refresh(folderId);
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : 'Не удалось создать папку');
    } finally {
      setCreating(false);
    }
  }

  const writable = listing?.writable === true;
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      className="m-auto w-11/12 max-w-4xl rounded-xl border border-line bg-white p-0 text-ink shadow-2xl backdrop:bg-black/40 max-md:h-[100dvh] max-md:w-full max-md:max-h-none max-md:rounded-none"
    >
      {open && (
        <div className="flex h-[min(48rem,90dvh)] min-w-0 flex-col max-md:h-full">
          <header className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3">
            <h2 id={titleId} className="font-semibold">Медиатека</h2>
            <button type="button" onClick={close} aria-label="Закрыть" className="px-2 text-xl">×</button>
          </header>
          <div className="min-w-0 shrink-0 space-y-3 border-b border-line p-4">
            <nav aria-label="Текущий путь" className="flex flex-wrap items-center gap-2 text-sm">
              {listing?.breadcrumbs.map((item, index) => (
                <span key={item.id} className="inline-flex max-w-full items-center gap-2">
                  {index > 0 && <span aria-hidden="true">/</span>}
                  <button
                    type="button"
                    className="min-w-0 break-words text-left underline"
                    aria-current={index === listing.breadcrumbs.length - 1 ? 'location' : undefined}
                    onClick={() => navigate(item.id)}
                  >
                    {item.name}
                  </button>
                </span>
              ))}
            </nav>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={primaryButton}
                disabled={!listing || !writable || paused}
                onClick={() => listing && browseFiles(listing.folder_id)}
              >
                Загрузить файлы
              </button>
              {listing?.can_create_folder && (
                <button type="button" className={borderButton} onClick={() => setFolderName('')}>Новая папка</button>
              )}
              <input
                ref={input}
                hidden
                type="file"
                accept="image/jpeg,image/png,image/webp"
                aria-label="Файлы для загрузки"
                multiple
                onChange={(event) => {
                  const target = inputTarget.current;
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = '';
                  if (target && files.length) setUploadError(enqueue(files, target.folderId, target.replacementId));
                }}
              />
              <span className="text-xs text-ink-light">JPEG, PNG, WebP · до 20 МиБ и 40 Мп на файл · до 20 файлов</span>
            </div>
            {folderName !== null && (
              <form className="flex flex-wrap gap-2" onSubmit={(event) => { event.preventDefault(); void addFolder(); }}>
                <input
                  aria-label="Имя папки"
                  className="min-w-0 flex-1 rounded-lg border border-line px-3 py-2 text-sm"
                  value={folderName}
                  onChange={(event) => setFolderName(event.target.value)}
                />
                <button type="submit" className={borderButton} disabled={creating || !folderName.trim()}>Создать</button>
                <button type="button" className={borderButton} onClick={() => setFolderName(null)}>Отмена</button>
              </form>
            )}
            {createError && <p role="alert" className="text-sm text-red-700">{createError}</p>}
            {uploadError && <p role="alert" className="text-sm text-red-700">{uploadError}</p>}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            {folderError && (
              <p role="alert" className="text-sm">{folderError}{' '}
                <button type="button" className="underline" onClick={() => setRevision((value) => value + 1)}>Повторить</button>
              </p>
            )}
            {listing && (
              <ul aria-label="Содержимое папки" className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5">
                {listing.folders.filter((folder) => includeLegacy || folder.id !== 'legacy-folder').map((item) => (
                  <li key={item.id} className="min-w-0">
                    <button
                      type="button"
                      onClick={() => navigate(item.id)}
                      className="flex aspect-square w-full min-w-0 flex-col items-center justify-center gap-2 rounded-lg border border-line p-2 text-sm"
                    >
                      <Folder size={28} aria-hidden="true" />
                      <span className="max-w-full break-words">{item.name}</span>
                    </button>
                  </li>
                ))}
                {listing.files.map((file) => (
                  <li key={file.id} className="min-w-0 space-y-1 rounded-lg border border-line p-2">
                    <Thumbnail key={file.preview_url} file={file} />
                    <label className="flex cursor-pointer items-start gap-2 text-sm">
                      <input
                        className="mt-1 shrink-0 accent-brand"
                        type={mode === 'single' ? 'radio' : 'checkbox'}
                        name={mode === 'single' ? radioName : undefined}
                        checked={selected.some(({ id }) => id === file.id)}
                        onChange={() => toggle(file)}
                      />
                      <span className="min-w-0 break-words">{file.name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {loading && <p role="status" className="py-2 text-sm">Загрузка папки…</p>}
            {!loading && listing && !listing.folders.length && !listing.files.length && (
              <p className="text-sm text-ink-light">В этой папке пока нет файлов</p>
            )}
            {listing?.has_more && (
              <button type="button" className={`${borderButton} mt-3`} disabled={loading || !!folderError} onClick={() => setPage((value) => value + 1)}>
                Показать ещё
              </button>
            )}
          </div>
          {uploads.length > 0 && (
            <section aria-label="Загрузка файлов" className="max-h-[25%] shrink-0 overflow-y-auto border-t border-line px-4 py-2">
              {paused && (
                <p className="mb-1 text-sm">
                  <a href="/login" target="_blank" rel="noopener noreferrer" className="underline">Войдите снова</a>
                  {' '}и нажмите «Повторить».
                </p>
              )}
              <ul className="space-y-2">
                {uploads.map((item) => (
                  <li key={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <span className="min-w-0 max-w-full break-words">{item.file.name}</span>
                    {item.status === 'queued' && <span>В очереди</span>}
                    {item.status === 'sending' && item.progress < 100 && (
                      <progress aria-label={`Загрузка ${item.file.name}`} max={100} value={item.progress} />
                    )}
                    {item.status === 'sending' && item.progress === 100 && <span>Обработка</span>}
                    {item.status === 'done' && <span>Загружен</span>}
                    {item.status === 'failed' && <span className="text-red-700">{item.error}</span>}
                    {item.retry && <button type="button" className="underline" onClick={() => void retry(item)}>Повторить</button>}
                    {item.replace && <button type="button" className="underline" onClick={() => browseFiles(item.folderId, item.id)}>Выбрать замену</button>}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <footer className="flex shrink-0 justify-end gap-2 border-t border-line p-4">
            <button type="button" className={borderButton} onClick={close}>Отмена</button>
            <button type="button" className={primaryButton} disabled={!selected.length} onClick={choose}>
              Выбрать{selected.length ? ` (${selected.length})` : ''}
            </button>
          </footer>
        </div>
      )}
    </dialog>
  );
}
