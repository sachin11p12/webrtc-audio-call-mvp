import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as fs from 'fs/promises';
import * as path from 'path';

export interface SavedRecording {
  filename: string;
  callId: string;
  recordedBy: string;
  sizeBytes: number;
  createdAt: string;
  url: string;
}

@Injectable()
export class RecordingsService {
  private readonly logger = new Logger(RecordingsService.name);
  private readonly storageDir = path.resolve(
    process.env.RECORDINGS_DIR || path.join(process.cwd(), 'recordings'),
  );

  private async ensureStorageDir(): Promise<void> {
    await fs.mkdir(this.storageDir, { recursive: true });
  }

  private sanitizeSegment(value: string, fallback: string): string {
    const cleaned = value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    return cleaned || fallback;
  }

  /**
   * Saves a mixed audio recording buffer to disk.
   * Structured as a standalone service so storage can later be swapped for S3/Blob.
   */
  async saveRecording(
    callId: string,
    recordedBy: string,
    audioBuffer: Buffer,
    mimeType = 'audio/webm',
  ): Promise<SavedRecording> {
    await this.ensureStorageDir();

    const safeCallId = this.sanitizeSegment(callId, 'unknown_call');
    const safeUser = this.sanitizeSegment(recordedBy, 'unknown_user');
    const ext = mimeType.includes('ogg') ? 'ogg' : 'webm';
    const stamp = Date.now();
    const filename = `${safeCallId}__${safeUser}__${stamp}.${ext}`;
    const filePath = path.join(this.storageDir, filename);

    await fs.writeFile(filePath, audioBuffer);

    const record: SavedRecording = {
      filename,
      callId: safeCallId,
      recordedBy: safeUser,
      sizeBytes: audioBuffer.length,
      createdAt: new Date(stamp).toISOString(),
      url: `/recordings/${encodeURIComponent(filename)}`,
    };

    this.logger.log(
      `Saved recording: file="${filename}" callId="${safeCallId}" by="${safeUser}" size=${audioBuffer.length}B`,
    );

    return record;
  }

  async listRecordings(): Promise<SavedRecording[]> {
    await this.ensureStorageDir();
    const entries = await fs.readdir(this.storageDir, { withFileTypes: true });
    const items: SavedRecording[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !/\.(webm|ogg)$/i.test(entry.name)) {
        continue;
      }

      const filePath = path.join(this.storageDir, entry.name);
      const stat = await fs.stat(filePath);
      const [callId = 'unknown', recordedBy = 'unknown'] = entry.name
        .replace(/\.(webm|ogg)$/i, '')
        .split('__');

      items.push({
        filename: entry.name,
        callId,
        recordedBy,
        sizeBytes: stat.size,
        createdAt: stat.birthtime.toISOString(),
        url: `/recordings/${encodeURIComponent(entry.name)}`,
      });
    }

    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getRecordingFilePath(filename: string): Promise<string> {
    await this.ensureStorageDir();
    const safeName = path.basename(filename);
    const resolved = path.resolve(this.storageDir, safeName);

    if (!resolved.startsWith(this.storageDir)) {
      throw new NotFoundException('Recording not found.');
    }

    try {
      await fs.access(resolved);
      return resolved;
    } catch {
      throw new NotFoundException(`Recording "${safeName}" not found.`);
    }
  }
}
