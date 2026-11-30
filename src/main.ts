import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { corsOptionsDelegate } from './config/cors';
import { configureHttpApplication } from './http-app';

async function bootstrap() {
  // rawBody: webhook LiveKit cần body gốc để xác minh chữ ký.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });

  app.enableCors(corsOptionsDelegate());
  configureHttpApplication(app);

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Di-Ichi Meeting API')
    .setDescription('Service quản lý cuộc họp trực tuyến dùng chung LiveKit')
    .setVersion('1.0')
    .addBearerAuth(
      { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      'access-token',
    )
    .addApiKey(
      { type: 'apiKey', in: 'header', name: 'X-Api-Key' },
      'sales-api-key',
    )
    .build();
  SwaggerModule.setup(
    'swagger',
    app,
    SwaggerModule.createDocument(app, swaggerConfig),
  );

  // ConfigModule đã nạp .env khi tạo app, nên đọc cổng sau NestFactory.create.
  // .env của CRM cũng có PORT (3004): production đặt PORT trong ecosystem.config.js để không trùng.
  await app.listen(process.env.PORT || 3005);
}
void bootstrap();
