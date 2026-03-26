import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type ConversationDocument = Conversation & Document;

@Schema()
export class Conversation {
  @Prop()
  state: string;

  @Prop()
  result: string;

  @Prop()
  startedAt: Date;

  @Prop({ type: [{ sender: String, content: String, type: String, createdAt: Date }] })
  messages: Array<{ sender: string; content: string; type: string; createdAt: Date }>;

  @Prop()
  companyId: number;

  @Prop()
  origin: string;
}

export const ConversationSchema = SchemaFactory.createForClass(Conversation);
