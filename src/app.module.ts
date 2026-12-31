import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ConfigModule } from '@nestjs/config';
import { ConversationsModule } from './conversations/conversations.module';
import { ScheduleModule } from '@nestjs/schedule';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    // Carga variables de entorno, incluyendo OPENAI_API_KEY
    ConfigModule.forRoot(),
    // Conexión a MongoDB
    MongooseModule.forRootAsync({
      useFactory: () => {
        const uri = process.env.MONGO_URI?.trim();
        if (!uri) throw new Error('MONGO_URI is required');
        return { uri };
      },
    }),
    ConversationsModule,
  ],
})
export class AppModule {}
