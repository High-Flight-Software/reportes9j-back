import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);


  // Habilitar CORS para permitir el acceso desde el frontend
  app.enableCors({
    origin: '*', // Permitir cualquier origen (puedes cambiarlo a 'http://localhost:3001' si quieres restringirlo)
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
    allowedHeaders: 'Content-Type, Authorization',
  });


  await app.listen(process.env.PORT ?? 3002);
}
bootstrap();
