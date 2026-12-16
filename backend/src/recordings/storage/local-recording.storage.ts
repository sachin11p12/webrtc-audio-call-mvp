import { NotFoundException } from '@nestjs/common';
import { Response } from 'express';
import * as fs from 'fs/promises';
import * as path from 'path';
import {
  RecordingStorageDriver,
  SavedRecording,
  SaveRecordingInput,
} from '../recordings.types';

export class LocalRecordingStorage implements RecordingStorageDriver {
  readonly mode = 'local' as const;
  private readonly storageDir: string;

  constructor(storageDir?: string) {
    this.storageDir = path.resolve(
      storageDir ||
        process.env.RECORDINGS_DIR ||
        path.join(process.cwd(), 'recordings'),
    );
  }

  private async ensureStorageDir(): Promise<void> {
    await fs.mkdir(this.storageDir, { recursive: true });
  }

  async save(input: SaveRecordingInput): Promise<SavedRecording> {
    await this.ensureStorageDir();
    const filePath = path.join(this.storageDir, input.filename);
    await fs.writeFile(filePath, input.audioBuffer);

    return {
      filename: input.filename,
      callId: input.callId,
      recordedBy: input.recordedBy,
      sizeBytes: input.audioBuffer.length,
      createdAt: new Date(input.timestampMs).toISOString(),
      url: `/recordings/${encodeURIComponent(input.filename)}`,
      storage: this.mode,
    };
  }

  async list(): Promise<SavedRecording[]> {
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
        storage: this.mode,
      });
    }

    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async sendToResponse(filename: string, res: Response): Promise<void> {
    await this.ensureStorageDir();
    const safeName = path.basename(filename);
    const resolved = path.resolve(this.storageDir, safeName);

    if (!resolved.startsWith(this.storageDir)) {
      throw new NotFoundException('Recording not found.');
    }

    try {
      await fs.access(resolved);
    } catch {
      throw new NotFoundException(`Recording "${safeName}" not found.`);
    }

    res.sendFile(resolved);
  }
}
