import { WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { Server } from 'socket.io';

@WebSocketGateway({ cors: true })
export class ConversationsGateway {
  @WebSocketServer()
  server: Server;

  notifyNewConversation(conversation: any) {
    this.server.emit('newConversation', conversation);
  }
}
