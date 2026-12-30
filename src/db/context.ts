import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { AppSettings, CanadianProvinceCode, RegionCode } from "../types.js";

export interface DbDefaults {
  region: RegionCode;
  currency: string;
  taxProvince: CanadianProvinceCode;
  ebayClientId?: string;
  ebayClientSecret?: string;
  /** Days sync events and alert log entries are kept. 0 keeps everything. */
  logRetentionDays: number;
}

export type Row = Record<string, unknown>;

export function nowIso(): string {
  return new Date().toISOString();
}

/** A price that is zero, negative or not a number is no price at all. */
export function positivePrice(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function parseJsonArray<T>(raw: unknown, fallback: T[] = []): T[] {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

/** The database handle plus the caches every data module shares. */
export class DbContext {
  private readonly statements = new Map<string, StatementSync>();
  private depth = 0;
  private settings: Map<string, string> | null = null;
  private settingsDataVersion = -1;
  /** Parsed settings, built from the raw values above and dropped with them. */
  appSettings: AppSettings | null = null;

  constructor(
    readonly db: DatabaseSync,
    readonly defaults: DbDefaults,
  ) {}

  /** Prepared statements are reused. Pass lists as JSON and read them with json_each so the text stays the same. */
  prepare(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  /** Runs `work` atomically. Calls inside another transaction become savepoints. */
  transaction<T>(work: () => T): T {
    const level = this.depth;
    this.db.exec(level === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT level_${level}`);
    this.depth = level + 1;
    try {
      const result = work();
      this.db.exec(level === 0 ? "COMMIT" : `RELEASE level_${level}`);
      return result;
    } catch (error) {
      // SQLite may already have rolled back on its own (for example when the disk is full).
      if (this.db.isTransaction) {
        this.db.exec(level === 0 ? "ROLLBACK" : `ROLLBACK TO level_${level}; RELEASE level_${level}`);
      }
      this.clearSettingsCache();
      throw error;
    } finally {
      this.depth = level;
    }
  }

  settingValues(): Map<string, string> {
    // data_version moves when another process writes, for example the command line.
    const version = Number((this.prepare("PRAGMA data_version").get() as Row).data_version);
    if (!this.settings || version !== this.settingsDataVersion) {
      this.clearSettingsCache();
      const rows = this.prepare("SELECT key, value FROM settings").all() as Array<{ key: string; value: string }>;
      this.settings = new Map(rows.map((row) => [row.key, row.value]));
      this.settingsDataVersion = version;
    }
    return this.settings;
  }

  clearSettingsCache(): void {
    this.settings = null;
    this.appSettings = null;
  }
}
