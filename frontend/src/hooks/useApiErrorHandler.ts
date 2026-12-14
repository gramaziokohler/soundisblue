/** Hook returning a handler that turns API errors into messages in the errors store (toast notifications). */

import { useCallback } from 'react';
import { useErrorsStore } from '@/store';

/**
 * Hook for handling API errors with toast notifications
 *
 * Usage:
 * ```ts
 * const handleError = useApiErrorHandler();
 *
 * try {
 *   await apiService.deleteProject(projectId);
 * } catch (error) {
 *   handleError(error, 'File upload failed');
 * }
 * ```
 */
export function useApiErrorHandler() {
  const { addError } = useErrorsStore();

  const handleError = useCallback((error: unknown, fallbackMessage?: string) => {
    let message = fallbackMessage || 'An error occurred';

    if (error instanceof Error) {
      message = error.message;
    } else if (typeof error === 'string') {
      message = error;
    }

    addError(message, 'error');
  }, [addError]);

  return handleError;
}
