import {
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Response } from 'express';
import * as path from 'path';
import { Readable } from 'stream';
import {
  RecordingStorageDriver,
  SavedRecording,
  SaveRecordingInput,
} from '../recordings.types';

interface S3SdkModule {
  S3Client: new (config: Record<string, unknown>) => {
    send: (command: unknown) => Promise<any>;
  };
  PutObjectCommand: new (input: Record<string, unknown>) => unknown;
  ListObjectsV2Command: new (input: Record<string, unknown>) => unknown;
  GetObjectCommand: new (input: Record<string, unknown>) => unknown;
}

/**
 * S3-backed recording storage driver.
 * Activated when RECORDINGS_USE_S3=true in environment configuration.
 * Requires `@aws-sdk/client-s3` and `AWS_S3_BUCKET` when enabled.
 */
export class S3RecordingStorage implements RecordingStorageDriver {
  readonly mode = 's3' as const;
  private readonly bucket: string;
  private readonly region: string;
  private readonly prefix: string;
  private sdk: S3SdkModule | null = null;
  private client: { send: (command: unknown) => Promise<any> } | null = null;

  constructor() {
    this.bucket = (process.env.AWS_S3_BUCKET || '').trim();
    this.region = (process.env.AWS_REGION || 'us-east-1').trim();
    this.prefix = (process.env.AWS_S3_PREFIX || 'recordings/')
      .trim()
      .replace(/^\/+/, '');
  }

  private getClient(): {
    sdk: S3SdkModule;
    client: { send: (command: unknown) => Promise<any> };
  } {
    if (!this.bucket) {
      throw new InternalServerErrorException(
        'RECORDINGS_USE_S3 is true, but AWS_S3_BUCKET is not configured.',
      );
    }

    if (!this.sdk) {
      try {
        // Loaded dynamically so local-only MVP runs without requiring AWS SDK installed.
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        this.sdk = require('@aws-sdk/client-s3') as S3SdkModule;
      } catch {
        throw new InternalServerErrorException(
          'RECORDINGS_USE_S3 is true, but "@aws-sdk/client-s3" is not installed. Run: npm install @aws-sdk/client-s3',
        );
      }
    }

    if (!this.client) {
      const config: Record<string, unknown> = { region: this.region };
      if (process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY) {
        config.credentials = {
          accessKeyId: process.env.AWS_ACCESS_KEY_ID,
          secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
        };
      }
      this.client = new this.sdk.S3Client(config);
    }

    return { sdk: this.sdk, client: this.client };
  }

  private buildKey(filename: string): string {
    const normalizedPrefix = this.prefix
      ? this.prefix.endsWith('/')
        ? this.prefix
        : `${this.prefix}/`
      : '';
    return `${normalizedPrefix}${path.basename(filename)}`;
  }

  async save(input: SaveRecordingInput): Promise<SavedRecording> {
    const { sdk, client } = this.getClient();
    const key = this.buildKey(input.filename);

    await client.send(
      new sdk.PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: input.audioBuffer,
        ContentType: input.mimeType || 'audio/webm',
        Metadata: {
          callId: input.callId,
          recordedBy: input.recordedBy,
        },
      }),
    );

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
    const { sdk, client } = this.getClient();
    const res = await client.send(
      new sdk.ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: this.prefix,
      }),
    );

    const contents: Array<{
      Key?: string;
      Size?: number;
      LastModified?: Date;
    }> = res.Contents || [];

    const items: SavedRecording[] = [];
    for (const obj of contents) {
      if (!obj.Key) {
        continue;
      }
      const filename = path.basename(obj.Key);
      if (!/\.(webm|ogg)$/i.test(filename)) {
        continue;
      }
      const [callId = 'unknown', recordedBy = 'unknown'] = filename
        .replace(/\.(webm|ogg)$/i, '')
        .split('__');

      items.push({
        filename,
        callId,
        recordedBy,
        sizeBytes: obj.Size ?? 0,
        createdAt: (obj.LastModified ?? new Date()).toISOString(),
        url: `/recordings/${encodeURIComponent(filename)}`,
        storage: this.mode,
      });
    }

    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async sendToResponse(filename: string, res: Response): Promise<void> {
    const { sdk, client } = this.getClient();
    const safeName = path.basename(filename);
    const key = this.buildKey(safeName);

    try {
      const output = await client.send(
        new sdk.GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );

      if (!output.Body) {
        throw new NotFoundException(`Recording "${safeName}" not found in S3.`);
      }

      if (output.ContentType) {
        res.setHeader('Content-Type', String(output.ContentType));
      }
      if (output.ContentLength !== undefined) {
        res.setHeader('Content-Length', String(output.ContentLength));
      }

      if (output.Body instanceof Readable) {
        output.Body.pipe(res);
      } else if (typeof output.Body.transformToByteArray === 'function') {
        const bytes = await output.Body.transformToByteArray();
        res.send(Buffer.from(bytes));
      } else {
        res.send(output.Body);
      }
    } catch (err: any) {
      if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
        throw new NotFoundException(`Recording "${safeName}" not found in S3.`);
      }
      throw err;
    }
  }
}
