import { Module } from '@nestjs/common';
import { AdminReports } from './application/admin-reports.js';
import { MongoAdminReports } from './infrastructure/mongo-admin-reports.js';

/**
 * Reporting (ADR-0007): admin paneli uchun faqat-o'qish read model. Boshqa kontekstlarni import
 * qilmaydi va ular buni bilmaydi; kolleksiyalarni aggregation bilan o'qiydi, hech qachon yozmaydi.
 */
@Module({
  providers: [{ provide: AdminReports, useClass: MongoAdminReports }],
  exports: [AdminReports],
})
export class ReportingModule {}
