import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import axios from 'axios';
import * as request from 'supertest';
import { ConversationsController } from './conversations.controller';
import { ConversationsService } from './conversations.service';
import { ReportAccessGuard } from './report-access.guard';

jest.mock('axios');
describe('Protected reports HTTP', () => {
  let app: INestApplication;
  const previous = { ...process.env };
  const userUuid = 'c3bff56d-e990-4aee-8534-a1aae02286a8';
  const service = {
    getFilteredConversations: jest.fn().mockResolvedValue({ conversations: [] }),
    generateReport: jest.fn().mockResolvedValue(Buffer.from('fixture')),
  };
  const valid = { status: 200, data: { statusCode: 200, data: { companyId: 88, userUuid } } };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ConversationsController],
      providers: [ReportAccessGuard, { provide: ConversationsService, useValue: service }],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    process.env = { ...previous, S9J_REPORTS_USER_UUIDS: userUuid, S9J_REPORTS_COMPANY_ID: '88',
      HICHAT_BACKEND_URL: 'https://backend.example.test/api' };
    (axios.get as jest.Mock).mockResolvedValue(valid);
  });
  afterAll(async () => { await app.close(); process.env = previous; });
  const get = (path: string) => request(app.getHttpServer()).get('/conversations' + path);
  const authorized = (path: string) => get(path).set('Authorization', 'Bearer local-fixture');

  it.each(['', '/access', '/report', '/report?desde=2026-01-01&hasta=2026-01-02'])(
    'blocks anonymous reads before the service %s', async path => {
      await get(path).expect(401);
      expect(axios.get).not.toHaveBeenCalled();
      expect(service.generateReport).not.toHaveBeenCalled();
      expect(service.getFilteredConversations).not.toHaveBeenCalled();
    },
  );

  it('requires the exact company and account and a configured permission', async () => {
    for (const account of [{ companyId: 99, userUuid }, { companyId: 88 }, { companyId: 88, userUuid: 'other' }]) {
      (axios.get as jest.Mock).mockResolvedValueOnce({ status: 200, data: { statusCode: 200, data: account } });
      await authorized('/report').expect(403);
    }
    delete process.env.S9J_REPORTS_USER_UUIDS;
    await authorized('/report').expect(403);
    expect(service.generateReport).not.toHaveBeenCalled();
  });

  it('fails closed on outage and rechecks before sending a generated download', async () => {
    (axios.get as jest.Mock).mockRejectedValueOnce(new Error('unavailable'));
    await authorized('/report').expect(503);
    (axios.get as jest.Mock).mockResolvedValueOnce(valid).mockRejectedValueOnce({ response: { status: 401 } });
    await authorized('/report').expect(401);
    expect(service.generateReport).toHaveBeenCalledTimes(1);
  });

  it('uses only the server-side company and caps report ranges and page sizes', async () => {
    await authorized('?companyId=1').expect(200).expect('Cache-Control', 'private, no-store');
    expect(service.getFilteredConversations).toHaveBeenCalledWith([88], 1, 10, undefined);
    await authorized('?limit=1000').expect(400);
    await authorized('/report?fecha=2026-02-31').expect(400);
    await authorized('/report?desde=2026-01-01&hasta=2026-02-01').expect(400);
    await authorized('/report?fecha=2026-01-01').expect(200);
    expect(service.generateReport).toHaveBeenCalledWith(88, '2026-01-01', undefined, undefined);
  });
});
