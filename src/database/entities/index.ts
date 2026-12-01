import { LoginTicketEntity } from './login-ticket.entity';
import { MeetingMemberEntity } from './meeting-member.entity';
import { MeetingRecordingEventEntity } from './meeting-recording-event.entity';
import { MeetingRecordingScheduleEntity } from './meeting-recording-schedule.entity';
import { MeetingRecordingEntity } from './meeting-recording.entity';
import { MeetingEntity } from './meeting.entity';
import { UserEntity } from './user.entity';

export {
  LoginTicketEntity,
  MeetingEntity,
  MeetingMemberEntity,
  MeetingRecordingEntity,
  MeetingRecordingEventEntity,
  MeetingRecordingScheduleEntity,
  UserEntity,
};
export const MEETING_ENTITIES = [
  MeetingEntity,
  MeetingMemberEntity,
  UserEntity,
  MeetingRecordingEntity,
  MeetingRecordingEventEntity,
  MeetingRecordingScheduleEntity,
  LoginTicketEntity,
];
