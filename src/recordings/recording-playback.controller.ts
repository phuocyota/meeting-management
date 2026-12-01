import {
  Controller,
  Get,
  Headers,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/decorators';
import type { PlaybackPurpose } from './playback-token';
import { RecordingsService } from './recordings.service';

type Range = { start: number; end: number } | 'invalid' | null;

/** "bytes=a-b" | "bytes=a-" | "bytes=-n"; chỉ một khoảng. */
export function parseRange(header: string | undefined, size: number): Range {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2])) return 'invalid';
  let start: number;
  let end: number;
  if (!match[1]) {
    start = Math.max(0, size - Number(match[2]));
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  }
  if (start > end || start >= size) return 'invalid';
  return { start, end };
}

function fileName(title: string, startedAt: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  const d = startedAt;
  const stamp =
    d.getFullYear() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    '-' +
    pad(d.getHours()) +
    pad(d.getMinutes());
  const ascii = 'meeting-' + stamp + '.mp4';
  const safe =
    title
      .replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ')
      .trim()
      .slice(0, 100) || 'meeting';
  return { ascii, utf8: encodeURIComponent(safe + ' ' + stamp + '.mp4') };
}

/**
 * Phát/tải video. Thẻ <video> không gửi được header Authorization nên xác thực bằng token ngắn hạn
 * trong query (cấp bởi POST /meetings/:id/recordings/:rid/playback-url).
 */
@Public()
@ApiTags('Ghi hình')
@Controller('recordings')
export class RecordingPlaybackController {
  constructor(private readonly recordings: RecordingsService) {}

  @Get(':recordingId/stream')
  @ApiOperation({
    summary: 'Phát bản ghi (hỗ trợ Range), xác thực bằng token trong query',
  })
  stream(
    @Param('recordingId', ParseUUIDPipe) id: string,
    @Query('token') token: string | undefined,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ) {
    return this.send(id.toLowerCase(), token, range, res, 'playback');
  }

  @Get(':recordingId/download')
  @ApiOperation({ summary: 'Tải bản ghi MP4, xác thực bằng token trong query' })
  download(
    @Param('recordingId', ParseUUIDPipe) id: string,
    @Query('token') token: string | undefined,
    @Headers('range') range: string | undefined,
    @Res() res: Response,
  ) {
    return this.send(id.toLowerCase(), token, range, res, 'download');
  }

  private async send(
    id: string,
    token: string | undefined,
    rangeHeader: string | undefined,
    res: Response,
    purpose: PlaybackPurpose,
  ) {
    const file = await this.recordings.openForPlayback(id, token, purpose);
    const name = fileName(file.title, file.startedAt);
    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Disposition',
      (purpose === 'download' ? 'attachment' : 'inline') +
        '; filename="' +
        name.ascii +
        "\"; filename*=UTF-8''" +
        name.utf8,
    );
    const range = parseRange(rangeHeader, file.size);
    if (range === 'invalid') {
      res.status(416).setHeader('Content-Range', 'bytes */' + file.size);
      res.end();
      return;
    }
    const part = range ?? { start: 0, end: file.size - 1 };
    if (range)
      res
        .status(206)
        .setHeader(
          'Content-Range',
          'bytes ' + part.start + '-' + part.end + '/' + file.size,
        );
    else res.status(200);
    res.setHeader('Content-Length', String(part.end - part.start + 1));
    const stream = await file.open(part);
    await new Promise<void>((resolve) => {
      stream.on('error', () => {
        res.destroy();
        resolve();
      });
      res.on('close', () => {
        stream.destroy();
        resolve();
      });
      stream.pipe(res);
    });
  }
}
