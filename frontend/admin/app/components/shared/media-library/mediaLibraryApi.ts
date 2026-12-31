import {
  ApiError,
  api,
  getTabId,
  MediaLibraryFileSchema,
  MediaLibraryFolderSchema,
  MediaLibraryPageSchema,
  toApiUrl,
} from '@memo/api-client';
import type { MediaLibraryFile } from '@memo/api-client';

export type MediaPurpose = 'general' | 'painting';

const path = '/api/v1/photo-library';

export function listLibrary(purpose: MediaPurpose, folderId: string | null, page: number, signal: AbortSignal) {
  const params = new URLSearchParams({ purpose, page: String(page) });
  if (folderId) params.set('folder_id', folderId);
  return api(`${path}?${params}`, MediaLibraryPageSchema, { signal });
}

export function createLibraryFolder(purpose: MediaPurpose, parentId: string, name: string) {
  return api(`${path}/folders`, MediaLibraryFolderSchema, {
    method: 'POST',
    body: JSON.stringify({ purpose, parent_id: parentId, name }),
  });
}

export function uploadLibraryFile(
  purpose: MediaPurpose,
  folderId: string,
  operationId: string,
  file: File,
  signal: AbortSignal,
  onProgress: (sent: number) => void,
): Promise<MediaLibraryFile> {
  const body = new FormData();
  body.append('purpose', purpose);
  body.append('folder_id', folderId);
  body.append('operation_id', operationId);
  body.append('file', file);

  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', toApiUrl(`${path}/upload`));
    request.withCredentials = true;
    request.timeout = 120_000;
    request.responseType = 'json';
    request.setRequestHeader('X-Memo-Tab-Id', getTabId());

    const cancel = () => request.abort();
    request.addEventListener('loadend', () => signal.removeEventListener('abort', cancel));
    request.addEventListener('abort', () => reject(new DOMException('Отменено', 'AbortError')));
    request.addEventListener('timeout', () => reject(new ApiError(503, 'Время загрузки истекло')));
    request.addEventListener('error', () => reject(new ApiError(503, 'Не удалось отправить файл')));
    request.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) onProgress(Math.min(99, Math.round(event.loaded / event.total * 100)));
    });
    request.upload.addEventListener('load', () => onProgress(100));
    request.addEventListener('load', () => {
      if (request.status >= 200 && request.status < 300) {
        const parsed = MediaLibraryFileSchema.safeParse(request.response);
        if (parsed.success) resolve(parsed.data);
        else reject(new ApiError(503, 'Не получен результат загрузки'));
        return;
      }
      const detail = request.response?.detail;
      reject(new ApiError(
        request.status,
        typeof detail?.message === 'string' ? detail.message : 'Не удалось загрузить файл',
        typeof detail?.code === 'string' ? detail.code : undefined,
      ));
    });

    if (signal.aborted) {
      reject(new DOMException('Отменено', 'AbortError'));
      return;
    }
    signal.addEventListener('abort', cancel, { once: true });
    request.send(body);
  });
}

export function libraryPreviewSrc(url: string): string {
  return toApiUrl(url);
}
