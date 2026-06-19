import { useEffect } from 'react';
import { appendAppLog } from '../store/useAppLogStore';

function formatUnknown(value: unknown): string {
  if (value instanceof Error) {
    return value.stack ?? `${value.name}: ${value.message}`;
  }

  if (typeof value === 'string') {
    return value;
  }

  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function useAppLogCapture() {
  useEffect(() => {
    const handleWindowError = (event: ErrorEvent) => {
      appendAppLog({
        level: 'error',
        scope: 'window',
        message: event.error
          ? formatUnknown(event.error)
          : event.message || 'Unhandled window error',
      });
    };

    const handleUnhandledRejection = (event: PromiseRejectionEvent) => {
      appendAppLog({
        level: 'error',
        scope: 'promise',
        message: formatUnknown(event.reason),
      });
    };

    window.addEventListener('error', handleWindowError);
    window.addEventListener('unhandledrejection', handleUnhandledRejection);

    return () => {
      window.removeEventListener('error', handleWindowError);
      window.removeEventListener('unhandledrejection', handleUnhandledRejection);
    };
  }, []);
}
