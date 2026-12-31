import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);


  // Habilitar CORS para permitir el acceso desde el frontend
  app.enableCors({
    origin: process.env.S9J_REPORTS_ORIGIN?.trim() || false,
    methods: 'GET,HEAD',
    allowedHeaders: 'Content-Type, Authorization',
  });


  await app.listen(process.env.PORT ?? 3002);
}
bootstrap();
