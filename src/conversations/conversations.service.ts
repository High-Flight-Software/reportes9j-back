// src/conversations/conversations.service.ts
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Conversation, ConversationDocument } from './conversation.schema';
import OpenAI from 'openai';
import axios from 'axios';
import { Pool } from 'pg';
import { Interval } from '@nestjs/schedule';
import { Injectable, Logger } from '@nestjs/common';
import { Workbook } from 'exceljs';
import * as JSZip from 'jszip'; // ✅ FIX: evita default-import issue

@Injectable()
export class ConversationsService {
  private readonly openai: OpenAI;
  private readonly allowedCompanyIds = [8]; // IDs para el webhook automático
  private readonly webhookUrl: string;
  private readonly pgPool: Pool;
  private readonly logger = new Logger(ConversationsService.name);

  constructor(
    @InjectModel(Conversation.name)
    private readonly conversationModel: Model<ConversationDocument>,
  ) {
    this.openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    this.webhookUrl =
      process.env.OPPORTUNITY_WEBHOOK_URL || 'http://localhost:3002/cloudy/web-hook';

    this.pgPool = new Pool({
      host: process.env.DB_HOST,
      port: 5432,
      user: process.env.DB_USERNAME,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
    });

    this.pgPool.on('error', (err) => {
      console.error('Postgres pool error', err);
    });

    console.log('✅ OpenAI inicializado');
  }

  // ===========================================================================
  // 1. OBTENCIÓN DE CONVERSACIONES (Filtros Generales)
  // ===========================================================================
  async getFilteredConversations(
    companyIds: number[],
    page: number,
    limit: number,
    fecha?: string,
  ): Promise<{
    conversations: ConversationDocument[];
    total: number;
    page: number;
    limit: number;
  }> {
    let dateFilter = {};
    if (fecha) {
      const startDate = new Date(fecha);
      startDate.setHours(0, 0, 0, 0);
      const endDate = new Date(fecha);
      endDate.setHours(23, 59, 59, 999);
      dateFilter = { startedAt: { $gte: startDate, $lte: endDate } };
    }

    const filter = {
      origin: 'whatsapp',
      companyId: { $in: companyIds },
      $expr: { $gt: [{ $size: '$messages' }, 3] },
      ...dateFilter,
    };

    const conversations = await this.conversationModel
      .find(filter)
      .sort({ startedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean()
      .exec();

    const sanitized = conversations.map((conv) => ({
      ...conv,
      messages: (conv.messages || []).filter(
        (m) => m.sender === 'user' || m.sender === 'assistant',
      ),
    }));

    const total = await this.conversationModel.countDocuments(filter);

    return { conversations: sanitized, total, page, limit };
  }

  // ===========================================================================
  // 2. PROMPT PARA REPORTE EXCEL
  // ===========================================================================
  private getAnalysisPrompt(): string {
    return `Eres un analista experto de calidad para un call center de Sanatorio. Tu tarea es analizar la conversación y extraer información estructurada en formato JSON.

INSTRUCCIONES CLAVE:

1. Si el bot deriva explícitamente, usa la categoría de derivación correspondiente.
2. Solo usa "abandonada_usuario" si NO hubo derivación ni resolución clara.

DEFINICIÓN EXACTA DE CATEGORÍAS DISPONIBLES PARA TI:
- derivado_imagenes: El bot derivó explícitamente al usuario a otro canal o número para estudios como radiologia, ecografia, etc.
- derivado_primera_vez: El bot derivó al usuario a un asesor humano o le indicó comunicarse por otra vía porque es la primera vez que solicita turno SOLO DEBES USAR ESTO SI EL BOT; POR SER LA PRIMERA VEZ, NO LO PUDO ATENDER. SI no le dio el turno porque tenia obra social prohibida, o por error del humano, no corresponde esta clasificacion.
- derivado_otro_sector: El bot derivó al usuario a otro sector (Laboratorio, Internación, Guardia, etc.) o a un asesor humano por un motivo distinto a imágenes o primera vez.
- abandonada_usuario: La conversación quedó inconclusa, el usuario dejó de responder y NO se llegó a ninguna derivación.
- error_sistema: El bot falló, dio mensaje de error técnico o entró en bucle.

NOTA IMPORTANTE: JAMÁS uses la clasificación "turno_brindado". Esa categoría está reservada para el sistema automático. Si ves que el bot dio un turno pero el sistema te pidió analizarlo, clasifícalo como "error_sistema" (porque debió ser automático) o "abandonada_usuario" si el usuario no confirmó.

Debes responder ÚNICAMENTE con un JSON válido con esta estructura:
{
  "clasificacion": "una_de_las_claves_anteriores_exacta",
  "sector": "Si fue derivado, indica el nombre del sector (EJ Whatsapp (tal numero) o (telefono tanto)",
  "motivo": "Explicación breve de por qué se derivó o la razón de la consulta (máx 10 palabras).",
  "resumen": "Resumen conciso de qué solicitó el paciente y cómo terminó la interacción (máx 20 palabras)."
}`;
  }

  // ===========================================================================
  // 3. GENERACIÓN DE REPORTE EXCEL
  //
  // ✅ Nuevo comportamiento:
  // - generateReport(fecha) => XLSX de ese día (como antes)
  // - generateReport(undefined, desde, hasta) => ZIP con 1 XLSX por día
  // ===========================================================================
  async generateReport(fecha?: string, desde?: string, hasta?: string): Promise<Buffer> {
    // Caso A: rango -> ZIP (1 archivo por día)
    if (desde && hasta) {
      const { startDate, endDate } = this.buildRange(desde, hasta);
      return this.generateZipReportsByDay(startDate, endDate);
    }

    // Caso B: fecha puntual (como venías usando)
    // Si no viene fecha, se usa últimas 24hs (tu lógica anterior)
    return this.generateSingleReportXlsx(fecha);
  }

  // ===========================================================================
  // 3.A) Genera 1 XLSX (fecha puntual o últimas 24hs)
  // ===========================================================================
  private async generateSingleReportXlsx(fecha?: string): Promise<Buffer> {
    let dateFilter = {};
    let logMessage: string;

    if (fecha) {
      const startDate = new Date(fecha);
      startDate.setHours(0, 0, 0, 0);
      const endDate = new Date(fecha);
      endDate.setHours(23, 59, 59, 999);
      dateFilter = { startedAt: { $gte: startDate, $lte: endDate } };
      logMessage = `Iniciando REPORTING AVANZADO para fecha ${fecha}.`;
    } else {
      const endDate = new Date();
      const startDate = new Date();
      startDate.setDate(endDate.getDate() - 1);
      dateFilter = { startedAt: { $gte: startDate } };
      logMessage = `Iniciando REPORTING AVANZADO para las últimas 24 horas.`;
    }

    this.logger.log(logMessage);

    const filter = {
      companyId: 118, // S9J
      ...dateFilter,
    };

    const conversations = await this.conversationModel
      .find(filter)
      .sort({ startedAt: 1 })
      .lean()
      .exec();

    this.logger.log(
      `Se encontraron ${conversations.length} conversaciones para analizar.`,
    );

    const { buffer } = await this.buildExcelFromConversations(conversations);

    this.logger.log('Reporte Excel generado exitosamente.');
    return buffer;
  }

  // ===========================================================================
  // 3.B) Genera ZIP con 1 XLSX por cada día del rango [start..end]
  // ===========================================================================
  private async generateZipReportsByDay(startDate: Date, endDate: Date): Promise<Buffer> {
    this.logger.log(
      `Generando ZIP de reportes por día desde ${startDate.toISOString()} hasta ${endDate.toISOString()}`,
    );

    const zip = new JSZip();

    const dates = this.enumerateDaysInclusive(startDate, endDate);

    for (const day of dates) {
      const dayStr = this.formatDateYYYYMMDD(day);

      const dayStart = new Date(day);
      dayStart.setHours(0, 0, 0, 0);

      const dayEnd = new Date(day);
      dayEnd.setHours(23, 59, 59, 999);

      const filter = {
        companyId: 118,
        startedAt: { $gte: dayStart, $lte: dayEnd },
      };

      this.logger.log(`📅 Generando reporte del día ${dayStr}...`);

      const conversations = await this.conversationModel
        .find(filter)
        .sort({ startedAt: 1 })
        .lean()
        .exec();

      const { buffer } = await this.buildExcelFromConversations(conversations);

      const fileName = `reporte_s9j_${dayStr}.xlsx`;
      zip.file(fileName, buffer);
    }

    const zipBuffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });

    this.logger.log(`✅ ZIP generado (${dates.length} archivos).`);
    return zipBuffer as unknown as Buffer;
  }

  // ===========================================================================
  // 3.C) Construye el Excel desde conversaciones (TU LÓGICA ORIGINAL, reutilizable)
  // ===========================================================================
  private async buildExcelFromConversations(conversations: any[]): Promise<{ buffer: Buffer }> {
    const stats: any = {
      total_conversations: conversations.length,
      turno_brindado: 0,
      derivado_imagenes: 0,
      derivado_primera_vez: 0,
      derivado_otro_sector: 0,
      abandonada_usuario: 0,
      error_sistema: 0,
      analysis_failed: 0,
    };

    const sectorStats: { [key: string]: number } = {};
    const detailed_results: any[] = [];

    for (const conv of conversations) {
      const convAny = conv as any;

      // 1. PREPARAR CHAT
      let firstBotSkipped = false;
      const cleanMessages = (conv.messages || []).filter((m) => {
        if (m.sender === 'system') return false;
        if (m.sender === 'assistant' && !firstBotSkipped) {
          firstBotSkipped = true;
          return false;
        }
        return true;
      });

      const fullChat = cleanMessages
        .map((m) => `[${m.sender === 'user' ? 'Cliente' : 'Bot'}]: ${m.content}`)
        .join('\n');

      let analysis = {
        clasificacion: 'analysis_failed',
        sector: '',
        motivo: '',
        resumen: 'No se pudo analizar',
      };

      const isSystemSuccess =
        convAny.state === 'completed' && convAny.result === 'success';

      if (isSystemSuccess) {
        analysis = {
          clasificacion: 'turno_brindado',
          sector: 'Central de turnos',
          motivo: 'Confirmado por Sistema',
          resumen:
            'El usuario completó el flujo exitosamente y obtuvo turno (State: Completed/Success).',
        };
      } else {
        const snippetForAI = fullChat.slice(0, 15000);

        if (snippetForAI.trim()) {
          try {
            const resp = await this.openai.chat.completions.create({
              model: 'gpt-4o-mini',
              temperature: 0,
              response_format: { type: 'json_object' },
              messages: [
                { role: 'system', content: this.getAnalysisPrompt() },
                {
                  role: 'user',
                  content: `Analiza esta conversación:\n${snippetForAI}`,
                },
              ],
            });

            const rawJson = resp.choices[0].message?.content;
            if (rawJson) {
              const parsed = JSON.parse(rawJson);
              analysis = { ...analysis, ...parsed };
            }
          } catch (error) {
            this.logger.error(
              `Error analizando la conversación ${conv._id}:`,
              error as any,
            );
          }
        }
      }

      // 3. ACTUALIZAR ESTADÍSTICAS
      let catKey = analysis.clasificacion || 'analysis_failed';

      if (!Object.prototype.hasOwnProperty.call(stats, catKey)) {
        if (catKey.includes('turno')) catKey = 'turno_brindado';
        else if (catKey.includes('imag')) catKey = 'derivado_imagenes';
        else if (catKey.includes('primera')) catKey = 'derivado_primera_vez';
        else if (catKey.includes('otro')) catKey = 'derivado_otro_sector';
        else if (catKey.includes('abandon')) catKey = 'abandonada_usuario';
        else if (catKey.includes('error')) catKey = 'error_sistema';
        else catKey = 'analysis_failed';
      }

      stats[catKey]++;

      if (analysis.sector && analysis.sector !== 'null') {
        const sectorName = analysis.sector.toUpperCase().trim();
        if (!sectorStats[sectorName]) sectorStats[sectorName] = 0;
        sectorStats[sectorName]++;
      }

      let contextInfo = '';
      if (analysis.sector && analysis.sector !== 'null')
        contextInfo = `Sector: ${analysis.sector}`;
      else if (analysis.motivo) contextInfo = `Motivo: ${analysis.motivo}`;

      const clientPhone =
        convAny.conversationId || convAny.phone || 'Desconocido';

      detailed_results.push({
        phone: clientPhone,
        startedAt: new Date(conv.startedAt).toLocaleString('es-AR'),
        classification: catKey,
        context: contextInfo,
        summary: analysis.resumen,
        msgCount: cleanMessages.length,
        fullChat: fullChat,
      });
    }

    this.logger.log('Análisis completado. Generando archivo Excel...');

    const wb = new Workbook();

    const summarySheet = wb.addWorksheet('Resumen Estadístico');

    summarySheet.mergeCells('A1:B1');
    summarySheet.getCell('A1').value = 'MÉTRICAS GENERALES';
    summarySheet.getCell('A1').font = { bold: true, size: 14 };

    summarySheet.getCell('A2').value = 'Categoría';
    summarySheet.getCell('B2').value = 'Total';
    summarySheet.getCell('A2').font = { bold: true };
    summarySheet.getCell('B2').font = { bold: true };

    const labels: any = {
      turno_brindado: '✅ Turnos Brindados',
      derivado_imagenes: '📷 Derivado a Imágenes',
      derivado_primera_vez: '🆕 Derivado Primera Vez',
      derivado_otro_sector: '➡️ Derivado a Otro Sector',
      abandonada_usuario: '❌ Abandonada por Usuario',
      error_sistema: '⚠️ Error de Sistema',
      analysis_failed: '❓ No Analizado / Otros',
    };

    let rowIdx = 3;
    summarySheet.getCell(`A${rowIdx}`).value = 'TOTAL CONVERSACIONES';
    summarySheet.getCell(`B${rowIdx}`).value = stats.total_conversations;
    rowIdx++;

    for (const key of Object.keys(stats)) {
      if (key === 'total_conversations') continue;
      summarySheet.getCell(`A${rowIdx}`).value = labels[key] || key;
      summarySheet.getCell(`B${rowIdx}`).value = stats[key];
      rowIdx++;
    }

    rowIdx += 2;
    summarySheet.mergeCells(`A${rowIdx}:B${rowIdx}`);
    summarySheet.getCell(`A${rowIdx}`).value =
      'DESGLOSE DE DERIVACIONES A SECTORES';
    summarySheet.getCell(`A${rowIdx}`).font = {
      bold: true,
      color: { argb: 'FF0000FF' },
    };
    rowIdx++;

    summarySheet.getCell(`A${rowIdx}`).value = 'Sector Destino';
    summarySheet.getCell(`B${rowIdx}`).value = 'Cant.';
    summarySheet.getCell(`A${rowIdx}`).font = { bold: true };
    summarySheet.getCell(`B${rowIdx}`).font = { bold: true };
    rowIdx++;

    const sortedSectors = Object.entries(sectorStats).sort(
      (a, b) => b[1] - a[1],
    );

    if (sortedSectors.length === 0) {
      summarySheet.getCell(`A${rowIdx}`).value =
        'Sin derivaciones específicas';
    } else {
      for (const [sector, count] of sortedSectors) {
        summarySheet.getCell(`A${rowIdx}`).value = sector;
        summarySheet.getCell(`B${rowIdx}`).value = count;
        rowIdx++;
      }
    }

    summarySheet.getColumn('A').width = 40;
    summarySheet.getColumn('B').width = 15;

    const detailsSheet = wb.addWorksheet('Detalle Completo');
    detailsSheet.columns = [
      { header: 'Fecha', key: 'startedAt', width: 20 },
      { header: 'Teléfono', key: 'phone', width: 18 },
      { header: 'Cant. Msj', key: 'msgCount', width: 10 },
      { header: 'Clasificación', key: 'classification', width: 25 },
      { header: 'Contexto / Motivo', key: 'context', width: 30 },
      { header: 'Resumen IA', key: 'summary', width: 50 },
      { header: 'Conversación Completa', key: 'fullChat', width: 100 },
    ];

    detailsSheet.getRow(1).font = { bold: true };

    const mappedDetailedResults = detailed_results.map((item) => ({
      ...item,
      classification: labels[item.classification] || item.classification,
    }));

    detailsSheet.addRows(mappedDetailedResults);

    detailsSheet.getColumn('fullChat').alignment = {
      wrapText: true,
      vertical: 'top',
    };
    detailsSheet.getColumn('summary').alignment = {
      wrapText: true,
      vertical: 'top',
    };
    detailsSheet.getColumn('context').alignment = {
      wrapText: true,
      vertical: 'top',
    };

    const buffer = (await wb.xlsx.writeBuffer()) as unknown as Buffer;
    return { buffer };
  }

  // ===========================================================================
  // Helpers para rango/días
  // ===========================================================================

  private buildRange(desde: string, hasta: string): { startDate: Date; endDate: Date } {
    const startDate = new Date(desde);
    startDate.setHours(0, 0, 0, 0);

    const endDate = new Date(hasta);
    endDate.setHours(0, 0, 0, 0);

    if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
      throw new Error('Formato inválido. Usá desde/hasta en YYYY-MM-DD');
    }
    if (startDate > endDate) {
      throw new Error('"desde" no puede ser mayor que "hasta"');
    }

    return { startDate, endDate };
  }

  private enumerateDaysInclusive(start: Date, end: Date): Date[] {
    const dates: Date[] = [];
    const cur = new Date(start);
    cur.setHours(0, 0, 0, 0);

    const endCopy = new Date(end);
    endCopy.setHours(0, 0, 0, 0);

    while (cur.getTime() <= endCopy.getTime()) {
      dates.push(new Date(cur));
      cur.setDate(cur.getDate() + 1);
    }
    return dates;
  }

  private formatDateYYYYMMDD(d: Date): string {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }

  // ===========================================================================
  // 4. MÉTODOS AUXILIARES Y WEBHOOKS (los dejo intactos, no los tocamos)
  // ===========================================================================

  private extractJson(raw: string): string {
    let trimmed = raw.trim();
    const codeBlockMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (codeBlockMatch) trimmed = codeBlockMatch[1].trim();
    trimmed = trimmed.replace(/^[“"](.*)[”"]$/s, '$1').trim();
    return trimmed;
  }

  async reportAndSendOpportunitiesByDate(date: string): Promise<any[]> {
    console.log(`\n🗓️ Inicio para fecha = ${date}`);

    const baseFilter = {
      origin: 'web',
      companyId: { $in: this.allowedCompanyIds },
      $expr: { $gt: [{ $size: '$messages' }, 3] },
    };
    const allConvs = await this.conversationModel.find(baseFilter).lean().exec();
    console.log(`🗄️ Recuperadas ${allConvs.length} conversaciones`);

    const byDate = allConvs.filter(
      (conv) => new Date(conv.startedAt).toISOString().split('T')[0] === date,
    );
    console.log(`📅 Después del filtro de fecha: ${byDate.length}`);

    const results: any[] = [];

    for (const conv of byDate) {
      const convId = conv._id.toString();

      const { rowCount } = await this.pgPool.query(
        'SELECT 1 FROM sent_conversations WHERE conv_id = $1',
        [convId],
      );
      if (rowCount > 0) {
        console.log(`⏭️ Conv ${convId} ya enviada, salto.`);
        results.push({ convId, status: 'skipped (already sent)' });
        continue;
      }

      const userMessages = (conv.messages || []).filter(
        (m) => m.sender === 'user',
      );
      const snippet = userMessages
        .map((m) => `${m.sender}: ${m.content}`)
        .join('\n')
        .slice(0, 25000);

      let raw: string;
      try {
        const resp = await this.openai.chat.completions.create({
          model: 'gpt-4o',
          temperature: 0,
          messages: [
            {
              role: 'system',
              content: `Analizarás esta conversación. Si el cliente deja datos RESPONDERÁS ÚNICAMENTE con este JSON EXACTO, sin comentarios, sin backticks, nada más:
{
  "nombre": "<nombre completo>",
  "telefono": "<número>",
  "email": "<correo>",
  "notas": "<aclaraciones>"
}
Si NO dejó datos, RESPONDE exactamente: SIN DATOS`,
            },
            { role: 'user', content: snippet },
          ],
        });
        raw = resp.choices[0].message!.content || '';
      } catch (err) {
        console.error(`❌ Error OpenAI conv ${convId}:`, err);
        results.push({ convId, status: 'error', error: err });
        continue;
      }

      const cleaned = this.extractJson(raw);
      if (cleaned === 'SIN DATOS') {
        console.log(`⚠️ Conv ${convId} skipped (SIN DATOS)`);
        results.push({ convId, status: 'skipped' });
        continue;
      }

      let parsed: any;
      try {
        parsed = JSON.parse(cleaned);
      } catch (err) {
        console.error(`❌ JSON parse error conv ${convId}:`, err);
        results.push({ convId, status: 'error', error: 'JSON parse error' });
        continue;
      }

      const [firstName, ...rest] = (parsed.nombre || '').split(' ');
      const lastName = rest.join(' ');
      const fullConversation = (conv.messages || [])
        .slice(2)
        .map((m) => ({
          sender: m.sender,
          content: m.content,
          createdAt: (m as any).createdAt,
        }));
      const payload = {
        sale: {
          client: {
            firstName,
            lastName,
            phone: parsed.telefono || '',
            email: parsed.email || '',
          },
        },
        conversation: { messages: fullConversation },
      };

      console.log(`📤 Enviando payload conv ${convId}`);
      try {
        const resp = await axios.post(this.webhookUrl, payload);
        console.log(`✅ Webhook responded for conv ${convId}:`, resp.data);

        await this.pgPool.query(
          'INSERT INTO sent_conversations(conv_id) VALUES($1)',
          [convId],
        );

        results.push({ convId, status: 'ok', webhookResponse: resp.data });
      } catch (err: any) {
        console.error(
          `❌ Webhook HTTP ERROR conv ${convId}:`,
          err.message || err,
        );
        results.push({ convId, status: 'error', error: err.message || err });
      }
    }

    console.log('🎯 Proceso finalizado. Summary:', results);
    return results;
  }

  @Interval(60 * 60 * 1000)
  private async handleHourlyOpportunities(): Promise<void> {
    const today = new Date().toISOString().split('T')[0];
    this.logger.log(`🕑 Worker horario: enviando oportunidades de ${today}`);
    try {
      const results = await this.reportAndSendOpportunitiesByDate(today);
      this.logger.log(
        `✅ Worker completado, envío: ${JSON.stringify(results)}`,
      );
    } catch (err: any) {
      this.logger.error(`❌ Error en worker horario: ${err.message}`, err.stack);
    }
  }
}
