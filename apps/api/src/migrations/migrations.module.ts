import { Module } from '@nestjs/common';
import { GeographyModule } from '../modules/geography/index.js';
import { LegacyCitiesToRegionsMigration } from './2026-12-13-legacy-cities-to-regions.js';
import { MIGRATIONS } from './migration.js';
import { MigrationRunner } from './migration-runner.js';

/**
 * Ma'lumotlar migratsiyalari: deploy'da avtomatik (OnApplicationBootstrap), har biri bir marta.
 * Holati: `schema_migrations` kolleksiyasi. Yangi migratsiya — shu ro'yxatga qo'shiladi.
 */
@Module({
  imports: [GeographyModule],
  providers: [
    LegacyCitiesToRegionsMigration,
    {
      provide: MIGRATIONS,
      inject: [LegacyCitiesToRegionsMigration],
      useFactory: (...migrations: unknown[]) => migrations,
    },
    MigrationRunner,
  ],
})
export class MigrationsModule {}
