// src/conversations/conversations.controller.ts
import { BadRequestException, Controller, ForbiddenException, Get, Query, Req, Res, UseGuards } from '@nestjs/common';
import { AuthorizedRequest, ReportAccessGuard } from './report-access.guard';
import { ConversationsService } from './conversations.service';
import { Response } from 'express';

function dateMs(value: string) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequestException();
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw new BadRequestException();
  return date.getTime();
}

@Controller('conversations')
@UseGuards(ReportAccessGuard)
export class ConversationsController {
  constructor(private readonly conversationsService: ConversationsService, private readonly guard: ReportAccessGuard) {}

  @Get('access')
  access() {
    return { authorized: true };
  }

  @Get()
  async getFilteredConversations(
    @Req() req: AuthorizedRequest,
    @Query('page') page = '1',
    @Query('limit') limit = '10',
    @Query('fecha') fecha?: string, // opcional
  ) {
    if (fecha !== undefined) dateMs(fecha);
    if (![page, limit].every(value => typeof value === 'string' && /^[1-9]\d{0,5}$/.test(value)) ||
        Number(limit) > 100) throw new BadRequestException();
    const allowedCompanyIds = [req.reportAccess.companyId];
    return this.conversationsService.getFilteredConversations(
      allowedCompanyIds,
      parseInt(page, 10),
      parseInt(limit, 10),
      fecha,
    );
  }

  /**
   * Reporte S9J:
   * - Si viene ?fecha=YYYY-MM-DD => devuelve 1 XLSX
   * - Si viene ?desde=YYYY-MM-DD&hasta=YYYY-MM-DD => devuelve ZIP con 1 XLSX por día
   *
   * Ejemplos:
   *  - /conversations/report?fecha=2026-02-18
   *  - /conversations/report?desde=2026-02-01&hasta=2026-02-18
   */
  @Get('report')
  async downloadReport(
    @Req() req: AuthorizedRequest,
    @Res() res: Response,
    @Query('fecha') fecha?: string,
    @Query('desde') desde?: string,
    @Query('hasta') hasta?: string,
  ) {
    if (fecha !== undefined) dateMs(fecha);
    if (desde !== undefined || hasta !== undefined) {
      if (!desde || !hasta || fecha !== undefined) throw new BadRequestException();
      const span = dateMs(hasta) - dateMs(desde);
      if (span < 0 || span > 30 * 86400000) throw new BadRequestException();
    }
    const isRange = Boolean(desde && hasta);

    const buffer = await this.conversationsService.generateReport(
      req.reportAccess.companyId,
      fecha,
      desde,
      hasta,
    );

    const current = await this.guard.authorize(req);
    if (current.companyId !== req.reportAccess.companyId || current.userUuid !== req.reportAccess.userUuid) {
      throw new ForbiddenException();
    }
    if (isRange) {
      const zipName = `reportes_s9j_${desde}_al_${hasta}.zip`;
      return res
        .set({
          'Content-Type': 'application/zip',
          'Content-Disposition': `attachment; filename="${zipName}"`,
        })
        .send(buffer);
    }

    // Caso: 1 día o default (últimas 24hs) => XLSX
    const fileName = fecha ? `reporte_s9j_${fecha}.xlsx` : 'reporte_s9j.xlsx';

    return res
      .set({
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${fileName}"`,
      })
      .send(buffer);
  }
}
