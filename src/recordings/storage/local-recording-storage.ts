import { createReadStream } from 'node:fs';
import { realpath, rm, stat, statfs } from 'node:fs/promises';
import { posix, resolve, sep } from 'node:path';
import type { Readable } from 'node:stream';
import { EncodedFileOutput, EncodedFileType } from 'livekit-server-sdk';
import { assertValidKey, type RecordingStorage } from './recording-storage';

/**
 * Egress (Docker) ghi vào egressRoot (ví dụ /out), thư mục đó được mount ra host tại hostRoot.
 * NAS dùng cùng cách, chỉ khác thư mục mount.
 */
export class LocalRecordingStorage implements RecordingStorage {
  constructor(
    readonly kind: 'local' | 'nas',
    private readonly egressRoot: string,
    private readonly hostRoot: string,
  ) {}

  egressOutput(key: string): EncodedFileOutput {
    assertValidKey(key);
    return new EncodedFileOutput({
      fileType: EncodedFileType.MP4,
      filepath: posix.join(this.egressRoot, key),
      disableManifest: true,
    });
  }

  async stat(key: string) {
    const path = await this.resolve(key);
    if (!path) return null;
    try {
      const info = await stat(path);
      return info.isFile() ? { size: info.size, mtime: info.mtime } : null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async openRead(
    key: string,
    range?: { start: number; end: number },
  ): Promise<Readable> {
    const path = await this.resolve(key);
    if (!path) throw new Error('Không tìm thấy file ghi hình');
    return createReadStream(path, range);
  }

  async delete(key: string): Promise<void> {
    const path = await this.resolve(key);
    if (path) await rm(path, { force: true });
  }

  async freeBytes(): Promise<number | null> {
    try {
      const info = await statfs(this.hostRoot);
      return Number(info.bavail) * Number(info.bsize);
    } catch {
      return null;
    }
  }

  /** Đường dẫn thật của key, chỉ khi nằm trong hostRoot (chống ../ và symlink trỏ ra ngoài); null nếu chưa có file. */
  private async resolve(key: string): Promise<string | null> {
    assertValidKey(key);
    const root = await realpath(this.hostRoot).catch(() => null);
    if (!root) return null;
    const candidate = resolve(root, key);
    const real = await realpath(candidate).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      },
    );
    if (!real) return null;
    if (!real.startsWith(root + sep)) {
      throw new Error('File ghi hình nằm ngoài thư mục cho phép');
    }
    return real;
  }
}
