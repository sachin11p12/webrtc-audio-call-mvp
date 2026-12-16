import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { RecordingsService } from './recordings.service';
import { RecordingStorageMode, SavedRecording } from './recordings.types';

const MAX_RECORDING_BYTES = 50 * 1024 * 1024; // 50 MB MVP limit

@Controller('recordings')
export class RecordingsController {
  constructor(private readonly recordingsService: RecordingsService) {}

  @Post(':callId')
  async uploadRecording(
    @Param('callId') callId: string,
    @Query('recordedBy') recordedBy = 'unknown',
    @Req() req: Request,
  ): Promise<{ ok: boolean; recording: SavedRecording }> {
    const buffer = await this.readRawBody(req, MAX_RECORDING_BYTES);
    if (buffer.length === 0) {
      throw new BadRequestException('Recording audio body is empty.');
    }

    const mimeType = String(req.headers['content-type'] || 'audio/webm');
    const recording = await this.recordingsService.saveRecording(
      callId,
      recordedBy,
      buffer,
      mimeType,
    );

    return { ok: true, recording };
  }

  @Get()
  async listRecordings(): Promise<{
    storage: RecordingStorageMode;
    recordings: SavedRecording[];
  }> {
    const recordings = await this.recordingsService.listRecordings();
    return {
      storage: this.recordingsService.getStorageMode(),
      recordings,
    };
  }

  @Get(':filename')
  async downloadRecording(
    @Param('filename') filename: string,
    @Res() res: Response,
  ): Promise<void> {
    await this.recordingsService.streamRecording(filename, res);
  }

  private readRawBody(req: Request, maxBytes: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;

      req.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
          reject(new BadRequestException('Recording exceeds 50 MB size limit.'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });

      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', (err) => reject(err));
    });
  }
}
