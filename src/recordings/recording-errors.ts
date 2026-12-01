import { HttpException, HttpStatus } from '@nestjs/common';

const NAMES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  503: 'Service Unavailable',
  507: 'Insufficient Storage',
};

/** Lỗi ghi hình: giữ dạng lỗi Nest ({statusCode, message, error}) và thêm code cho FE. */
export class RecordingError extends HttpException {
  constructor(
    status: HttpStatus | number,
    readonly code: string,
    message: string,
  ) {
    super(
      { statusCode: status, error: NAMES[status] ?? 'Error', message, code },
      status,
    );
  }
}

export const recordingError = (status: number, code: string, message: string) =>
  new RecordingError(status, code, message);
