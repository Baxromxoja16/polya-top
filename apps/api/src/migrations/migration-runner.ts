import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Clock } from '@polya/shared-kernel';
import type { Connection } from 'mongoose';
import { MIGRATIONS, type Migration } from './migration.js';

interface MigrationDoc {
  _id: string;
  status: 'running' | 'done' | 'failed';
  startedAt: Date;
  finishedAt?: Date;
  result?: Record<string, unknown>;
  error?: string;
}

/** Shu vaqtdan uzoq "running" turgan qulf — o'lgan jarayonniki, olib qo'yiladi */
const STALE_LOCK_MS = 15 * 60_000;
const COLLECTION = 'schema_migrations';

/**
 * Deploy paytida kutilayotgan migratsiyalarni tartib bilan bajaradi.
 * Bir nechta instans bir vaqtda ko'tarilsa ham har migratsiyani faqat bittasi bajaradi (qulf).
 */
@Injectable()
export class MigrationRunner implements OnApplicationBootstrap {
  readonly #logger = new Logger(MigrationRunner.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @Inject(MIGRATIONS) private readonly migrations: Migration[],
    private readonly clock: Clock,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    for (const migration of [...this.migrations].sort((a, b) => a.id.localeCompare(b.id))) {
      await this.run(migration);
    }
  }

  private get col() {
    return this.connection.collection<MigrationDoc>(COLLECTION);
  }

  private async run(migration: Migration): Promise<void> {
    if (!(await this.acquire(migration.id))) return;
    const started = Date.now();
    this.#logger.log(`migration ${migration.id}: started`);
    try {
      const result = await migration.up();
      await this.col.updateOne(
        { _id: migration.id },
        { $set: { status: 'done', finishedAt: this.clock.now(), result }, $unset: { error: '' } },
      );
      this.#logger.log({ result, ms: Date.now() - started }, `migration ${migration.id}: done`);
    } catch (error) {
      await this.col.updateOne(
        { _id: migration.id },
        { $set: { status: 'failed', finishedAt: this.clock.now(), error: String(error) } },
      );
      this.#logger.error(`migration ${migration.id}: failed — ${String(error)}`);
      throw error;
    }
  }

  /** `true` — shu jarayon bajaradi; `false` — allaqachon bajarilgan yoki boshqasi bajarmoqda */
  private async acquire(id: string): Promise<boolean> {
    const now = this.clock.now();
    try {
      await this.col.insertOne({ _id: id, status: 'running', startedAt: now });
      return true;
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
    }
    const existing = await this.col.findOne({ _id: id });
    if (!existing || existing.status === 'done') return false;
    const stale = now.getTime() - existing.startedAt.getTime() > STALE_LOCK_MS;
    if (existing.status === 'running' && !stale) {
      this.#logger.warn(`migration ${id}: another instance is running it — skipped`);
      return false;
    }
    // Avvalgi urinish yiqilgan yoki uzilib qolgan — qayta urinamiz (migratsiyalar idempotent)
    const taken = await this.col.updateOne(
      { _id: id, status: existing.status, startedAt: existing.startedAt },
      { $set: { status: 'running', startedAt: now } },
    );
    return taken.modifiedCount === 1;
  }
}
