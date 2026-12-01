import { Injectable } from '@nestjs/common';
import type { WebhookEvent } from 'livekit-server-sdk';
import { RecordingsService } from './recordings.service';

const EGRESS_EVENTS = new Set([
  'egress_started',
  'egress_updated',
  'egress_ended',
]);

/** Webhook egress_* của LiveKit: cập nhật trạng thái bản ghi. Egress của phòng không phải meeting bị bỏ qua. */
@Injectable()
export class RecordingWebhookService {
  constructor(private readonly recordings: RecordingsService) {}

  handles(event: WebhookEvent) {
    return EGRESS_EVENTS.has(event.event);
  }

  async handle(event: WebhookEvent): Promise<void> {
    if (!this.handles(event)) return;
    await this.recordings.applyEgressInfo(event.egressInfo, {
      type: event.event,
      eventId: event.id || undefined,
    });
  }
}
