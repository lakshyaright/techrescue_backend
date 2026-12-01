const db = require('./db');

let schemaReady = false;
let schemaReadyPromise = null;

/**
 * Idempotently upgrades existing PostgreSQL databases with new columns & tables
 * required for ticket locations, attachments, conversation metadata, reports,
 * and extended organization profile fields.
 */
async function runSchemaUpgrade() {
  const statements = [
    `DO $$ BEGIN
      ALTER TYPE ticket_status ADD VALUE IF NOT EXISTS 'CANCELLED';
    EXCEPTION
      WHEN duplicate_object THEN null;
    END $$;`,
    `DO $$ BEGIN
      ALTER TYPE ticket_status ADD VALUE IF NOT EXISTS 'ON_HOLD';
    EXCEPTION
      WHEN duplicate_object THEN null;
    END $$;`,
    `DO $$ BEGIN
      ALTER TYPE ticket_status ADD VALUE IF NOT EXISTS 'UNDER_OBSERVATION';
    EXCEPTION
      WHEN duplicate_object THEN null;
    END $$;`,
    `ALTER TABLE queries ADD COLUMN IF NOT EXISTS location VARCHAR(255);`,
    `ALTER TABLE queries ADD COLUMN IF NOT EXISTS resolved_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL;`,
    `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS is_internal_note BOOLEAN DEFAULT false;`,
    `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS is_system BOOLEAN DEFAULT false;`,
    `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS is_read BOOLEAN DEFAULT false;`,
    `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS read_at TIMESTAMP WITH TIME ZONE;`,
    `ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachment_url TEXT;`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS industry VARCHAR(120);`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS company_size VARCHAR(60);`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS website VARCHAR(255);`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS gstin VARCHAR(64);`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS timezone VARCHAR(80);`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS primary_environment VARCHAR(120);`,
    `ALTER TABLE users ADD COLUMN IF NOT EXISTS escalation_contact VARCHAR(255);`,
    `CREATE TABLE IF NOT EXISTS ticket_attachments (
      id VARCHAR(64) PRIMARY KEY,
      query_id VARCHAR(64) NOT NULL REFERENCES queries(id) ON DELETE CASCADE,
      file_name VARCHAR(255) NOT NULL,
      file_size VARCHAR(50),
      file_type VARCHAR(120),
      file_url TEXT,
      uploaded_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      uploaded_by_name VARCHAR(255),
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );`,
    `CREATE INDEX IF NOT EXISTS idx_ticket_attachments_query ON ticket_attachments(query_id);`,
    `CREATE TABLE IF NOT EXISTS ticket_reports (
      id VARCHAR(64) PRIMARY KEY,
      query_id VARCHAR(64) NOT NULL REFERENCES queries(id) ON DELETE CASCADE,
      reported_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
      reason VARCHAR(120) NOT NULL,
      details TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );`,
    `CREATE INDEX IF NOT EXISTS idx_ticket_reports_query ON ticket_reports(query_id);`
  ];

  for (const sql of statements) {
    try {
      await db.query(sql);
    } catch (err) {
      console.warn('[ensureSchema] Non-fatal DDL notice:', err.message);
    }
  }
  schemaReady = true;
}

function isSchemaReady() {
  return schemaReady;
}

function ensureSchema() {
  if (schemaReady) return Promise.resolve();
  if (!schemaReadyPromise) {
    schemaReadyPromise = runSchemaUpgrade().catch((err) => {
      console.warn('[ensureSchema] Schema check deferred:', err.message);
      schemaReadyPromise = null;
    });
  }
  return schemaReadyPromise;
}

module.exports = { ensureSchema, isSchemaReady };
