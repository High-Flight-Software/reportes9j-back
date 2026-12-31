import { ConversationsService } from './conversations.service';

it('projects only visible messages and scopes the listing to the report company', async () => {
  const query = { find: jest.fn().mockReturnThis(), sort: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(), lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue([{ _id: '1', state: 'closed', startedAt: 1, redisSession: 'private',
      messages: [{ sender: 'system', content: 'private' }, { sender: 'user', content: 'hello', extra: 'private' }] }]),
    countDocuments: jest.fn().mockResolvedValue(1) };
  const service = new ConversationsService(query as any);
  const result = await service.getFilteredConversations([88], 1, 10);
  expect(query.find).toHaveBeenCalledWith(expect.objectContaining({ companyId: { $in: [88] } }));
  expect(result.conversations).toEqual([{ _id: '1', state: 'closed', startedAt: 1,
    messages: [{ sender: 'user', content: 'hello' }] }]);
});
