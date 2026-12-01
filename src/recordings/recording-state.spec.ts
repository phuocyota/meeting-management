import { EgressStatus } from 'livekit-server-sdk';
import { isStale, nanosToDate, nextStatus } from './recording-state';

describe('recording-state', () => {
  const S = EgressStatus;
  it.each([
    ['starting', S.EGRESS_ACTIVE, false, { status: 'active', errorCode: null }],
    [
      'starting',
      S.EGRESS_COMPLETE,
      true,
      { status: 'completed', errorCode: null },
    ],
    ['active', S.EGRESS_ENDING, false, { status: 'stopping', errorCode: null }],
    [
      'stopping',
      S.EGRESS_COMPLETE,
      true,
      { status: 'completed', errorCode: null },
    ],
    [
      'stopping',
      S.EGRESS_COMPLETE,
      false,
      { status: 'failed', errorCode: 'RECORDING_FILE_MISSING' },
    ],
    [
      'active',
      S.EGRESS_FAILED,
      false,
      { status: 'failed', errorCode: 'EGRESS_FAILED' },
    ],
    [
      'active',
      S.EGRESS_ABORTED,
      false,
      { status: 'failed', errorCode: 'EGRESS_ABORTED' },
    ],
    [
      'active',
      S.EGRESS_LIMIT_REACHED,
      true,
      { status: 'completed', errorCode: 'LIMIT_REACHED' },
    ],
    [
      'active',
      S.EGRESS_LIMIT_REACHED,
      false,
      { status: 'failed', errorCode: 'LIMIT_REACHED' },
    ],
  ] as const)('%s + %s (file %s) → %o', (current, egress, file, expected) => {
    expect(nextStatus(current, egress, file)).toEqual(expected);
  });

  it.each([
    ['stopping', S.EGRESS_ACTIVE],
    ['active', S.EGRESS_ACTIVE],
    ['active', S.EGRESS_STARTING],
    ['completed', S.EGRESS_FAILED],
    ['failed', S.EGRESS_COMPLETE],
    ['deleted', S.EGRESS_ACTIVE],
  ] as const)(
    'không lùi/không sửa bản ghi đã kết thúc: %s + %s',
    (current, egress) => {
      expect(nextStatus(current, egress, true)).toBeNull();
    },
  );

  it('sự kiện cũ hơn bị bỏ qua', () => {
    expect(isStale(null, 5n)).toBe(false);
    expect(isStale('10', 5n)).toBe(true);
    expect(isStale('10', 10n)).toBe(false);
    expect(isStale('10', 11n)).toBe(false);
  });

  it('đổi nano giây sang Date', () => {
    expect(nanosToDate(0n)).toBeNull();
    expect(nanosToDate(1_700_000_000_000_000_000n)?.toISOString()).toBe(
      '2023-11-14T22:13:20.000Z',
    );
  });
});
