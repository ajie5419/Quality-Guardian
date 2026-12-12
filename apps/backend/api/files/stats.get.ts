import { defineEventHandler } from 'h3';
import { authorizeFileCenterRead } from '~/modules/file-storage/file-read-access';
import { FileStorageService } from '~/modules/file-storage/file-storage.service';
import { logApiError } from '~/utils/api-logger';
import {
  internalServerErrorResponse,
  useResponseSuccess,
} from '~/utils/response';

export default defineEventHandler(async (event) => {
  await authorizeFileCenterRead(event);

  try {
    return useResponseSuccess(await FileStorageService.getStorageStats());
  } catch (error) {
    logApiError('file-storage-stats', error, undefined, event);
    return internalServerErrorResponse(
      event,
      'Failed to get file storage stats',
    );
  }
});
