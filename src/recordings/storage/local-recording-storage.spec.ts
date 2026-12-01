import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EncodedFileType } from 'livekit-server-sdk';
import { LocalRecordingStorage } from './local-recording-storage';
import { recordingIdFromPath, recordingKey } from './recording-storage';

const M = '11111111-1111-4111-8111-111111111111';
const R = '22222222-2222-4222-8222-222222222222';

describe('LocalRecordingStorage', () => {
  let root: string;
  let storage: LocalRecordingStorage;
  const key = recordingKey(M, R);

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'rec-'));
    storage = new LocalRecordingStorage('local', '/out', root);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('output egress là MP4 trong thư mục của container', () => {
    const output = storage.egressOutput(key);
    expect(output.fileType).toBe(EncodedFileType.MP4);
    expect(output.filepath).toBe('/out/meetings/' + M + '/' + R + '.mp4');
    expect(recordingIdFromPath(output.filepath)).toBe(R);
  });

  it('từ chối key không do server sinh', () => {
    for (const bad of [
      '../etc/passwd',
      '/etc/passwd',
      'meetings/x/y.mp4',
      'meetings/' + M + '/../' + R + '.mp4',
    ]) {
      expect(() => storage.egressOutput(bad)).toThrow();
    }
    expect(() => recordingKey('../x', R)).toThrow();
  });

  it('stat/đọc theo range/xoá idempotent', async () => {
    expect(await storage.stat(key)).toBeNull();
    await mkdir(join(root, 'meetings', M), { recursive: true });
    await writeFile(join(root, key), Buffer.from('0123456789'));
    expect((await storage.stat(key))?.size).toBe(10);
    const chunks: Buffer[] = [];
    for await (const chunk of await storage.openRead(key, { start: 2, end: 5 }))
      chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('2345');
    await storage.delete(key);
    expect(await storage.stat(key)).toBeNull();
    await expect(storage.delete(key)).resolves.toBeUndefined();
    expect(await storage.freeBytes()).toBeGreaterThan(0);
  });

  it('không theo symlink trỏ ra ngoài thư mục ghi hình', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'outside-'));
    await writeFile(join(outside, 'secret.mp4'), 'secret');
    await mkdir(join(root, 'meetings', M), { recursive: true });
    await symlink(join(outside, 'secret.mp4'), join(root, key));
    await expect(storage.stat(key)).rejects.toThrow(/ngoài/);
    await expect(storage.delete(key)).rejects.toThrow(/ngoài/);
    expect(await readFile(join(outside, 'secret.mp4'), 'utf8')).toBe('secret');
    await rm(outside, { recursive: true, force: true });
  });
});
