import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ConfigModule } from '@nestjs/config';
import { ConversationsModule } from './conversations/conversations.module';
import { ConversationsGateway } from './conversations/conversations.gateway';
import { ScheduleModule } from '@nestjs/schedule';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    // Carga variables de entorno, incluyendo OPENAI_API_KEY
    ConfigModule.forRoot(),
    // Conexión a MongoDB
    MongooseModule.forRoot(process.env.MONGO_URI || 'mongodb+srv://highflightsoftware:x7lkOONLL6y9BZ8m@hichatassistant.vdxx7.mongodb.net/hichatbot-prod?retryWrites=true&w=majority&appName=hichatassistan', {
      dbName: 'hichatbot-prod',
    }),
    ConversationsModule,
  ],
  providers: [ConversationsGateway],
})
export class AppModule {}
