-- 002_init_demo_schema.sql: Target Business Schema for DataBridge Demo Organization

CREATE SCHEMA IF NOT EXISTS demo;

CREATE TABLE IF NOT EXISTS demo.departments (
  id BIGSERIAL PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  dep_type INTEGER NOT NULL DEFAULT 1,
  budget NUMERIC(14, 2) CHECK (budget IS NULL OR budget >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS demo.awards (
  id BIGSERIAL PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  bonus_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (bonus_amount >= 0),
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS demo.employees (
  id BIGSERIAL PRIMARY KEY,
  source_id TEXT NOT NULL UNIQUE,
  employee_code TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  department_id BIGINT NOT NULL REFERENCES demo.departments(id),
  salary NUMERIC(12, 2) NOT NULL CHECK (salary >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  address_city TEXT,
  address_country TEXT,
  address_postal_code TEXT,
  skills JSONB NOT NULL DEFAULT '[]'::jsonb,
  hired_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_demo_employees_department_id
  ON demo.employees (department_id);

CREATE TABLE IF NOT EXISTS demo.employee_awards (
  employee_id BIGINT NOT NULL REFERENCES demo.employees(id) ON DELETE CASCADE,
  award_id BIGINT NOT NULL REFERENCES demo.awards(id) ON DELETE CASCADE,
  awarded_at TIMESTAMPTZ,
  citation TEXT,
  PRIMARY KEY (employee_id, award_id)
);

CREATE INDEX IF NOT EXISTS idx_demo_employee_awards_award_id
  ON demo.employee_awards (award_id);
