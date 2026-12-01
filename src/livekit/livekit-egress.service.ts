import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  EgressClient,
  type EgressInfo,
  type EncodedFileOutput,
  type EncodingOptionsPreset,
  type ListEgressOptions,
  TwirpError,
} from 'livekit-server-sdk';

/** Lỗi của egress đã dừng/không tồn tại: dừng lại coi như thành công. */
const alreadyStopped = (error: unknown) =>
  error instanceof TwirpError &&
  (error.code === 'not_found' || error.code === 'failed_precondition');

/** Client LiveKit Egress, dùng cùng LIVEKIT_URL/LIVEKIT_API_* với LiveKitService. */
@Injectable()
export class LiveKitEgressService {
  private readonly logger = new Logger(LiveKitEgressService.name);
  private client?: EgressClient;

  async startRoomComposite(
    roomName: string,
    file: EncodedFileOutput,
    layout: string,
    preset: EncodingOptionsPreset,
  ): Promise<EgressInfo> {
    try {
      return await this.egress().startRoomCompositeEgress(
        roomName,
        { file },
        { layout, encodingOptions: preset },
      );
    } catch (error) {
      this.fail('bắt đầu ghi hình', error);
    }
  }

  /** null khi egress đã dừng hoặc không còn. */
  async stop(egressId: string): Promise<EgressInfo | null> {
    try {
      return await this.egress().stopEgress(egressId);
    } catch (error) {
      if (alreadyStopped(error)) return null;
      this.fail('dừng ghi hình', error);
    }
  }

  async list(options: ListEgressOptions): Promise<EgressInfo[]> {
    try {
      return await this.egress().listEgress(options);
    } catch (error) {
      if (error instanceof TwirpError && error.code === 'not_found') return [];
      this.fail('đọc danh sách ghi hình', error);
    }
  }

  private egress(): EgressClient {
    if (!this.client) {
      const apiKey = process.env.LIVEKIT_API_KEY?.trim();
      const apiSecret = process.env.LIVEKIT_API_SECRET?.trim();
      const url =
        process.env.LIVEKIT_URL?.trim() ||
        process.env.LIVEKIT_PUBLIC_URL?.trim();
      if (!apiKey || !apiSecret || !url) {
        throw new ServiceUnavailableException(
          'LiveKit credentials chưa được cấu hình',
        );
      }
      this.client = new EgressClient(url, apiKey, apiSecret);
    }
    return this.client;
  }

  private fail(action: string, error: unknown): never {
    this.logger.error('Không thể ' + action + ': ' + String(error));
    throw new ServiceUnavailableException('Không thể kết nối LiveKit Egress');
  }
}
