/**
 * TechRescue Database Schema & Seed Initializer
 * Automatically applies DDL tables and seed data to the configured PostgreSQL instance.
 * Run: npm run db:init
 */

require('dotenv').config();
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

const isProduction = process.env.NODE_ENV === 'production';
const isAzure = (process.env.DATABASE_URL && process.env.DATABASE_URL.includes('postgres.database.azure.com')) ||
                (process.env.DB_HOST && process.env.DB_HOST.includes('postgres.database.azure.com'));
const useSSL = process.env.DB_SSL === 'true' || isAzure || (isProduction && process.env.DB_SSL !== 'false');

const pool = new Pool(
  process.env.DATABASE_URL
    ? {
        connectionString: process.env.DATABASE_URL,
        ssl: useSSL ? { rejectUnauthorized: false } : false,
      }
    : {
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '5432', 10),
        user: process.env.DB_USER || 'techrescue_user',
        password: process.env.DB_PASSWORD || 'techrescue_pass',
        database: process.env.DB_NAME || 'techrescue_db',
        ssl: useSSL ? { rejectUnauthorized: false } : false,
      }
);

// Fallback embedded SQL if external files are not in folder
const DDL_SQL = `
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

DO $$ BEGIN
    CREATE TYPE user_role AS ENUM ('CLIENT', 'EXPERT', 'ENGINEER', 'ADMIN');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE ticket_status AS ENUM (
        'OPEN', 'ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'UNDER_OBSERVATION',
        'TRAVELING', 'ON_SITE', 'WAITING_FOR_CLIENT', 'RESOLVED', 
        'CLIENT_CONFIRMED', 'CLOSED', 'CANCELLED'
    );
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    ALTER TYPE ticket_status ADD VALUE IF NOT EXISTS 'CANCELLED';
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    ALTER TYPE ticket_status ADD VALUE IF NOT EXISTS 'ON_HOLD';
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    ALTER TYPE ticket_status ADD VALUE IF NOT EXISTS 'UNDER_OBSERVATION';
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE ticket_priority AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE escrow_status AS ENUM ('ESCROW_HELD', 'RELEASED', 'REFUNDED');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(64) PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role user_role NOT NULL,
    company VARCHAR(255),
    phone VARCHAR(50),
    location VARCHAR(255),
    title VARCHAR(255),
    bio TEXT,
    rating NUMERIC(3, 2) DEFAULT 5.0,
    reviews_count INT DEFAULT 0,
    hourly_rate NUMERIC(10, 2) DEFAULT 0,
    experience_years INT DEFAULT 0,
    verified BOOLEAN DEFAULT false,
    is_available BOOLEAN DEFAULT true,
    completed_jobs_count INT DEFAULT 0,
    total_earnings NUMERIC(12, 2) DEFAULT 0,
    industry VARCHAR(120),
    company_size VARCHAR(60),
    website VARCHAR(255),
    gstin VARCHAR(64),
    timezone VARCHAR(80),
    primary_environment VARCHAR(120),
    escalation_contact VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS industry VARCHAR(120);
ALTER TABLE users ADD COLUMN IF NOT EXISTS company_size VARCHAR(60);
ALTER TABLE users ADD COLUMN IF NOT EXISTS website VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS gstin VARCHAR(64);
ALTER TABLE users ADD COLUMN IF NOT EXISTS timezone VARCHAR(80);
ALTER TABLE users ADD COLUMN IF NOT EXISTS primary_environment VARCHAR(120);
ALTER TABLE users ADD COLUMN IF NOT EXISTS escalation_contact VARCHAR(255);

CREATE TABLE IF NOT EXISTS user_skills (
    id SERIAL PRIMARY KEY,
    user_id VARCHAR(64) REFERENCES users(id) ON DELETE CASCADE,
    skill VARCHAR(100) NOT NULL,
    CONSTRAINT unique_user_skill UNIQUE(user_id, skill)
);

CREATE TABLE IF NOT EXISTS queries (
    id VARCHAR(64) PRIMARY KEY,
    ticket_number VARCHAR(64) UNIQUE NOT NULL,
    title VARCHAR(255) NOT NULL,
    category VARCHAR(100) NOT NULL,
    subcategory VARCHAR(100) NOT NULL,
    impact VARCHAR(50) NOT NULL,
    urgency VARCHAR(50) NOT NULL,
    priority ticket_priority NOT NULL,
    status ticket_status NOT NULL DEFAULT 'OPEN',
    client_id VARCHAR(64) REFERENCES users(id) ON DELETE RESTRICT,
    assigned_expert_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    assigned_engineer_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    short_description TEXT NOT NULL,
    detailed_description TEXT NOT NULL,
    location VARCHAR(255),
    environment VARCHAR(100) NOT NULL,
    assignment_group VARCHAR(100) NOT NULL,
    engineer_location VARCHAR(255),
    estimated_cost NUMERIC(10, 2) NOT NULL,
    actual_cost NUMERIC(10, 2),
    is_escrow_funded BOOLEAN DEFAULT false,
    is_payment_released BOOLEAN DEFAULT false,
    sla_deadline TIMESTAMP WITH TIME ZONE NOT NULL,
    sla_breached BOOLEAN DEFAULT false,
    resolution_summary TEXT,
    preventive_measures TEXT,
    resolved_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    client_rating INT,
    client_feedback TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    resolved_at TIMESTAMP WITH TIME ZONE,
    closed_at TIMESTAMP WITH TIME ZONE
);

ALTER TABLE queries ADD COLUMN IF NOT EXISTS location VARCHAR(255);
ALTER TABLE queries ADD COLUMN IF NOT EXISTS resolved_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_queries_status ON queries(status);
CREATE INDEX IF NOT EXISTS idx_queries_client ON queries(client_id);
CREATE INDEX IF NOT EXISTS idx_queries_expert ON queries(assigned_expert_id);
CREATE INDEX IF NOT EXISTS idx_queries_engineer ON queries(assigned_engineer_id);

CREATE TABLE IF NOT EXISTS work_logs (
    id VARCHAR(64) PRIMARY KEY,
    query_id VARCHAR(64) REFERENCES queries(id) ON DELETE CASCADE,
    author_id VARCHAR(64) REFERENCES users(id) ON DELETE CASCADE,
    hours_spent NUMERIC(5, 2) NOT NULL,
    notes TEXT NOT NULL,
    is_diagnostic BOOLEAN DEFAULT false,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS chat_messages (
    id VARCHAR(64) PRIMARY KEY,
    query_id VARCHAR(64) REFERENCES queries(id) ON DELETE CASCADE,
    sender_id VARCHAR(64) REFERENCES users(id) ON DELETE CASCADE,
    message TEXT NOT NULL,
    attachment_name VARCHAR(255),
    attachment_url TEXT,
    is_internal_note BOOLEAN DEFAULT false,
    is_system BOOLEAN DEFAULT false,
    is_read BOOLEAN DEFAULT false,
    read_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS attachment_url TEXT;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS is_internal_note BOOLEAN DEFAULT false;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS is_system BOOLEAN DEFAULT false;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS is_read BOOLEAN DEFAULT false;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS read_at TIMESTAMP WITH TIME ZONE;

CREATE INDEX IF NOT EXISTS idx_chat_query ON chat_messages(query_id);

CREATE TABLE IF NOT EXISTS ticket_attachments (
    id VARCHAR(64) PRIMARY KEY,
    query_id VARCHAR(64) NOT NULL REFERENCES queries(id) ON DELETE CASCADE,
    file_name VARCHAR(255) NOT NULL,
    file_size VARCHAR(50),
    file_type VARCHAR(120),
    file_url TEXT,
    uploaded_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    uploaded_by_name VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ticket_attachments_query ON ticket_attachments(query_id);

CREATE TABLE IF NOT EXISTS ticket_reports (
    id VARCHAR(64) PRIMARY KEY,
    query_id VARCHAR(64) NOT NULL REFERENCES queries(id) ON DELETE CASCADE,
    reported_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    reason VARCHAR(120) NOT NULL,
    details TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_ticket_reports_query ON ticket_reports(query_id);

CREATE TABLE IF NOT EXISTS payments (
    id VARCHAR(64) PRIMARY KEY,
    ticket_id VARCHAR(64) REFERENCES queries(id) ON DELETE CASCADE,
    client_id VARCHAR(64) REFERENCES users(id) ON DELETE RESTRICT,
    payee_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    amount NUMERIC(10, 2) NOT NULL,
    platform_fee NUMERIC(10, 2) NOT NULL,
    net_payout NUMERIC(10, 2) NOT NULL,
    status escrow_status NOT NULL DEFAULT 'ESCROW_HELD',
    invoice_number VARCHAR(100) UNIQUE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS activity_logs (
    id VARCHAR(64) PRIMARY KEY,
    query_id VARCHAR(64) REFERENCES queries(id) ON DELETE SET NULL,
    ticket_number VARCHAR(64),
    user_id VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL,
    user_name VARCHAR(255) NOT NULL,
    user_role user_role NOT NULL,
    action VARCHAR(255) NOT NULL,
    details TEXT NOT NULL,
    activity_type VARCHAR(50) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
`;

async function initDatabase() {
  console.log('>>> Initializing TechRescue Database (Clean Schema Only)...');
  const client = await pool.connect();
  try {
    console.log('[1/1] Applying DDL Schema (Tables, Enums, Indexes)...');
    await client.query(DDL_SQL);
    console.log('✅ Schema tables created successfully! (No dummy seed data inserted)');

    const res = await client.query('SELECT count(*) as user_count FROM users');
    const qRes = await client.query('SELECT count(*) as query_count FROM queries');
    console.log(`\n🎉 Database initialized! Users: ${res.rows[0].user_count}, Queries: ${qRes.rows[0].query_count}`);
  } catch (err) {
    console.error('❌ Failed to initialize database:', err);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

initDatabase();
