import { Response } from 'express';

export type RecordingStorageMode = 'local' | 's3';

export interface SavedRecording {
  filename: string;
  callId: string;
  recordedBy: string;
  sizeBytes: number;
  createdAt: string;
  url: string;
  storage: RecordingStorageMode;
}

export interface SaveRecordingInput {
  filename: string;
  callId: string;
  recordedBy: string;
  audioBuffer: Buffer;
  mimeType: string;
  timestampMs: number;
}

export interface RecordingStorageDriver {
  readonly mode: RecordingStorageMode;
  save(input: SaveRecordingInput): Promise<SavedRecording>;
  list(): Promise<SavedRecording[]>;
  sendToResponse(filename: string, res: Response): Promise<void>;
}
