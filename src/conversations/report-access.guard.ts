import {
  CanActivate, ExecutionContext, ForbiddenException, Injectable, Logger,
  ServiceUnavailableException, UnauthorizedException,
} from '@nestjs/common';
import { Request, Response } from 'express';
import axios from 'axios';

export interface AuthorizedRequest extends Request {
  reportAccess: { userUuid: string; companyId: number };
}

@Injectable()
export class ReportAccessGuard implements CanActivate {
  private readonly logger = new Logger(ReportAccessGuard.name);

  async authorize(req: Request) {
    const authorization = req.headers.authorization;
    if (typeof authorization !== 'string' || !/^Bearer [^\s,]+$/i.test(authorization)) {
      throw new UnauthorizedException();
    }
    const allowed = (process.env.S9J_REPORTS_USER_UUIDS || '').split(',').map(s => s.trim()).filter(Boolean);
    const companyId = Number(process.env.S9J_REPORTS_COMPANY_ID);
    if (!allowed.length || !Number.isSafeInteger(companyId) || companyId <= 0) throw new ForbiddenException();
    const url = new URL(process.env.HICHAT_BACKEND_URL || 'about:blank');
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1')) {
      throw new ServiceUnavailableException();
    }
    // The Backend resolves the user's current membership from Auth and its own database.
    const response = await axios.get(url.href.replace(/\/+$/, '') + '/company-statistics/report/access', {
      headers: { Authorization: authorization, 'Cache-Control': 'no-store' },
      timeout: 5000, maxRedirects: 0, proxy: false,
    }).catch(err => {
      if (err.response?.status === 401) throw new UnauthorizedException();
      if (err.response?.status === 403) throw new ForbiddenException();
      throw new ServiceUnavailableException();
    });
    const account = response.data?.data;
    if (response.status !== 200 || response.data?.statusCode !== 200 || account?.companyId !== companyId ||
        typeof account.userUuid !== 'string' || !allowed.includes(account.userUuid)) {
      throw new ForbiddenException();
    }
    return { companyId, userUuid: account.userUuid as string };
  }

  async canActivate(context: ExecutionContext) {
    const http = context.switchToHttp();
    const req = http.getRequest<AuthorizedRequest>();
    http.getResponse<Response>().setHeader('Cache-Control', 'private, no-store');
    req.reportAccess = await this.authorize(req);
    this.logger.log('report.authorized actor=' + req.reportAccess.userUuid + ' company=' +
      req.reportAccess.companyId + ' route=' + context.getHandler().name);
    return true;
  }
}
