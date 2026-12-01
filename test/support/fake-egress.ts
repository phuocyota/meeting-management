import {
  EgressInfo,
  EgressStatus,
  type EncodedFileOutput,
  type ListEgressOptions,
  RoomCompositeEgressRequest,
} from 'livekit-server-sdk';
import type { LiveKitEgressService } from '../../src/livekit/livekit-egress.service';

/** LiveKit Egress giả: giữ trạng thái egress trong bộ nhớ, ghi lại lệnh start/stop để test kiểm tra. */
export function createFakeEgress() {
  const egresses = new Map<string, EgressInfo>();
  const calls = {
    started: [] as Array<{ room: string; filepath: string; layout: string }>,
    stopped: [] as string[],
  };
  let seq = 0;
  let created = 0;
  let nextError: Error | null = null;
  /** updatedAt tăng dần (nano giây) như LiveKit. */
  const tick = () => BigInt(Date.now()) * 1_000_000n + BigInt(++seq);

  const set = (
    egressId: string,
    status: EgressStatus,
    extra: Partial<EgressInfo> = {},
  ) => {
    const info = egresses.get(egressId);
    if (!info) throw new Error('egress không tồn tại: ' + egressId);
    info.status = status;
    info.updatedAt = tick();
    if (status === EgressStatus.EGRESS_ACTIVE && !info.startedAt)
      info.startedAt = tick();
    if (status >= EgressStatus.EGRESS_COMPLETE) info.endedAt = tick();
    Object.assign(info, extra);
    return info.clone();
  };

  const egress = {
    startRoomComposite: jest.fn(
      (room: string, file: EncodedFileOutput, layout: string) => {
        if (nextError) {
          const error = nextError;
          nextError = null;
          return Promise.reject(error);
        }
        const egressId = 'EG_' + ++created;
        const info = new EgressInfo({
          egressId,
          roomName: room,
          status: EgressStatus.EGRESS_STARTING,
          updatedAt: tick(),
          request: {
            case: 'roomComposite',
            value: new RoomCompositeEgressRequest({
              roomName: room,
              layout,
              fileOutputs: [file],
            }),
          },
        });
        egresses.set(egressId, info);
        calls.started.push({ room, filepath: file.filepath, layout });
        return Promise.resolve(info.clone());
      },
    ),
    stop: jest.fn((egressId: string) => {
      calls.stopped.push(egressId);
      const info = egresses.get(egressId);
      if (!info || info.status >= EgressStatus.EGRESS_COMPLETE)
        return Promise.resolve(null);
      return Promise.resolve(set(egressId, EgressStatus.EGRESS_ENDING));
    }),
    list: jest.fn((options: ListEgressOptions) =>
      Promise.resolve(
        [...egresses.values()]
          .filter(
            (info) => !options.egressId || info.egressId === options.egressId,
          )
          .filter(
            (info) => !options.roomName || info.roomName === options.roomName,
          )
          .filter(
            (info) =>
              !options.active || info.status < EgressStatus.EGRESS_COMPLETE,
          )
          .map((info) => info.clone()),
      ),
    ),
  };
  return {
    egress: egress as unknown as LiveKitEgressService,
    fake: egress,
    calls,
    egresses,
    /** Đổi trạng thái egress và trả EgressInfo như webhook sẽ gửi. */
    set,
    failNextStart: (error = new Error('egress down')) => {
      nextError = error;
    },
  };
}
