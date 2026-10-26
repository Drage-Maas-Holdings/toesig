// The error kinds the backend returns, so a screen can react to the kind.
export type ErrorKind = 'no_key' | 'rejected_key' | 'network' | 'invalid' | 'storage';

// `field` names the form field an `invalid` error belongs to, when the Worker said which.
export type AppError = { kind: ErrorKind; message: string; field?: string };

function isAppError(error: unknown): error is AppError {
  return (
    typeof error === 'object' &&
    error !== null &&
    typeof (error as AppError).kind === 'string' &&
    typeof (error as AppError).message === 'string'
  );
}

// The text to show for anything a command, or the call itself, rejected with.
export function errorMessage(error: unknown): string {
  if (isAppError(error)) return error.message;
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  return 'Something went wrong.';
}

export function errorKind(error: unknown): ErrorKind | undefined {
  return isAppError(error) ? error.kind : undefined;
}

export function errorField(error: unknown): string | undefined {
  return isAppError(error) ? error.field : undefined;
}
