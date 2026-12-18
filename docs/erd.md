# Entity-Relationship Diagram (PostgreSQL Target & Ops)

```mermaid
erDiagram
  DEMO_DEPARTMENTS ||--o{ DEMO_EMPLOYEES : "department_id"
  DEMO_EMPLOYEES ||--o{ DEMO_EMPLOYEE_AWARDS : "employee_id"
  DEMO_AWARDS ||--o{ DEMO_EMPLOYEE_AWARDS : "award_id"

  OPS_MIGRATION_JOBS ||--o{ OPS_JOB_STEPS : "job_id"
  OPS_MIGRATION_JOBS ||--o{ OPS_BATCH_RESULTS : "job_id"
  OPS_MIGRATION_JOBS ||--o{ OPS_CHECKPOINTS : "job_id"
  OPS_MIGRATION_JOBS ||--o{ OPS_REJECTED_RECORDS : "job_id"
  OPS_MIGRATION_JOBS ||--o{ OPS_RECONCILIATION_RESULTS : "job_id"

  DEMO_DEPARTMENTS {
    bigint id PK
    text source_id UK
    text code UK
    text name
    int dep_type
    numeric budget
    boolean is_active
  }

  DEMO_AWARDS {
    bigint id PK
    text source_id UK
    text code UK
    text title
    text category
    numeric bonus_amount
  }

  DEMO_EMPLOYEES {
    bigint id PK
    text source_id UK
    text employee_code UK
    text full_name
    text email UK
    bigint department_id FK
    numeric salary
    jsonb skills
  }

  DEMO_EMPLOYEE_AWARDS {
    bigint employee_id PK,FK
    bigint award_id PK,FK
    timestamptz awarded_at
    text citation
  }
```
