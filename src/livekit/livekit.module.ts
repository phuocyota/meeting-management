import { Module } from '@nestjs/common';
import { LiveKitEgressService } from './livekit-egress.service';
import { LiveKitService } from './livekit.service';

/** Một instance LiveKitService/LiveKitEgressService dùng chung cho cuộc họp và ghi hình. */
@Module({
  providers: [LiveKitService, LiveKitEgressService],
  exports: [LiveKitService, LiveKitEgressService],
})
export class LiveKitModule {}
