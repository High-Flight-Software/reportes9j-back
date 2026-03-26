// src/conversations/conversations.controller.ts
import { Body, Controller, Get, Post, Query, Res } from '@nestjs/common';
import { ConversationsService } from './conversations.service';
import { Response } from 'express';

@Controller('conversations')
export class ConversationsController {
  constructor(private readonly conversationsService: ConversationsService) {}

  @Get()
  async getFilteredConversations(
    @Query('page') page = '1',
    @Query('limit') limit = '10',
    @Query('fecha') fecha?: string, // opcional
  ) {
    const allowedCompanyIds = [8, 16];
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
    @Res() res: Response,
    @Query('fecha') fecha?: string,
    @Query('desde') desde?: string,
    @Query('hasta') hasta?: string,
  ) {
    // Prioridad: rango (si están ambos)
    const isRange = Boolean(desde && hasta);

    const buffer = await this.conversationsService.generateReport(
      fecha,
      desde,
      hasta,
    );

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

  /**
   * Endpoint para procesar y enviar oportunidades por fecha.
   * Ejemplo body: { "fecha": "2025-05-15" }
   */
  @Post('report-opportunities')
  async reportAndSendOpportunities(@Body('fecha') fecha: string) {
    if (!fecha) {
      return { success: false, error: 'Falta el parámetro fecha (YYYY-MM-DD)' };
    }
    const result =
      await this.conversationsService.reportAndSendOpportunitiesByDate(fecha);
    return { success: true, result };
  }
}
