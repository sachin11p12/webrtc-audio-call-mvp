import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create(AppModule);

  const rawCors = process.env.CORS_ORIGIN;
  const origin =
    !rawCors || rawCors.trim() === '*'
      ? true
      : rawCors
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);

  app.enableCors({
    origin,
    credentials: true,
  });

  const port = Number(process.env.PORT) || 3000;
  await app.listen(port, '0.0.0.0');
  logger.log(`Signaling server listening on http://0.0.0.0:${port}`);
}

void bootstrap();
