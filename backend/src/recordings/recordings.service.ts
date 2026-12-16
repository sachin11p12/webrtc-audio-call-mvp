import { Injectable, Logger } from '@nestjs/common';
import { Response } from 'express';
import {
  RecordingStorageDriver,
  RecordingStorageMode,
  SavedRecording,
} from './recordings.types';
import { LocalRecordingStorage } from './storage/local-recording.storage';
import { S3RecordingStorage } from './storage/s3-recording.storage';

@Injectable()
export class RecordingsService {
  private readonly logger = new Logger(RecordingsService.name);
  private readonly driver: RecordingStorageDriver;

  constructor() {
    const useS3 =
      String(process.env.RECORDINGS_USE_S3 || 'false').toLowerCase() === 'true';

    this.driver = useS3
      ? new S3RecordingStorage()
      : new LocalRecordingStorage();

    this.logger.log(
      `Recordings storage initialized: mode="${this.driver.mode}" (RECORDINGS_USE_S3=${useS3})`,
    );
  }

  getStorageMode(): RecordingStorageMode {
    return this.driver.mode;
  }

  private sanitizeSegment(value: string, fallback: string): string {
    const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    return cleaned || fallback;
  }

  async saveRecording(
    callId: string,
    recordedBy: string,
    audioBuffer: Buffer,
    mimeType = 'audio/webm',
  ): Promise<SavedRecording> {
    const safeCallId = this.sanitizeSegment(callId, 'unknown_call');
    const safeUser = this.sanitizeSegment(recordedBy, 'unknown_user');
    const ext = mimeType.includes('ogg') ? 'ogg' : 'webm';
    const timestampMs = Date.now();
    const filename = `${safeCallId}__${safeUser}__${timestampMs}.${ext}`;

    const record = await this.driver.save({
      filename,
      callId: safeCallId,
      recordedBy: safeUser,
      audioBuffer,
      mimeType,
      timestampMs,
    });

    this.logger.log(
      `Saved recording [${this.driver.mode}]: file="${filename}" callId="${safeCallId}" by="${safeUser}" size=${audioBuffer.length}B`,
    );
    return record;
  }

  async listRecordings(): Promise<SavedRecording[]> {
    return this.driver.list();
  }

  async streamRecording(filename: string, res: Response): Promise<void> {
    await this.driver.sendToResponse(filename, res);
  }
}
