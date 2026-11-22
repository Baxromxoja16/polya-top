import { Schema, type Types } from 'mongoose';
import type {
  StandingSource,
  StandingStatus,
  TerminateReason,
} from '../domain/standing-booking.js';

export const STANDING_MODEL = 'StandingBooking';

export interface StandingDocument {
  _id: Types.ObjectId;
  code: string;
  pitchId: Types.ObjectId;
  venueId: Types.ObjectId;
  ownerId: Types.ObjectId;
  playerId: Types.ObjectId | null;
  guest: { name: string; phone: string | null } | null;
  source: StandingSource;
  weekday: number;
  hour: number;
  hours: number;
  startsOn: string;
  endsOn: string | null;
  status: StandingStatus;
  terminateReason: TerminateReason | null;
  note: string | null;
  materializedUntil: string | null;
  expiresAt: Date | null;
  confirmedBy: string | null;
  endingNoticeFor: string | null;
  history: {
    at: Date;
    from: StandingStatus | null;
    to: StandingStatus;
    by: string | null;
    note: string | null;
  }[];
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

export const StandingSchema = new Schema<StandingDocument>(
  {
    code: { type: String, required: true },
    pitchId: { type: Schema.Types.ObjectId, required: true },
    venueId: { type: Schema.Types.ObjectId, required: true },
    ownerId: { type: Schema.Types.ObjectId, required: true },
    playerId: { type: Schema.Types.ObjectId, default: null },
    guest: { type: Schema.Types.Mixed, default: null },
    source: { type: String, required: true },
    weekday: { type: Number, required: true },
    hour: { type: Number, required: true },
    hours: { type: Number, required: true },
    startsOn: { type: String, required: true },
    endsOn: { type: String, default: null },
    status: { type: String, required: true },
    terminateReason: { type: String, default: null },
    note: { type: String, default: null },
    materializedUntil: { type: String, default: null },
    expiresAt: { type: Date, default: null },
    confirmedBy: { type: String, default: null },
    endingNoticeFor: { type: String, default: null },
    history: { type: Schema.Types.Mixed, default: [] },
    createdAt: { type: Date, required: true },
    updatedAt: { type: Date, required: true },
    version: { type: Number, required: true },
  },
  { collection: 'standing_bookings', versionKey: false },
);
StandingSchema.index({ code: 1 }, { unique: true, name: 'uniq_code' });
StandingSchema.index({ pitchId: 1, weekday: 1, status: 1 }, { name: 'pitch_weekday_status' });
StandingSchema.index({ playerId: 1, status: 1 }, { name: 'player_status' });
StandingSchema.index({ venueId: 1, status: 1 }, { name: 'venue_status' });
StandingSchema.index({ status: 1, materializedUntil: 1 }, { name: 'status_window' });
StandingSchema.index({ status: 1, expiresAt: 1 }, { name: 'status_expires' });
