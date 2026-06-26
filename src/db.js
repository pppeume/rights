import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DB_PATH || join(__dirname, '..', 'data', 'attendance.db');

mkdirSync(dirname(DB_PATH), { recursive: true });

export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ---------------------------------------------------------------------------
// Schema (MVP-1)
//   기준정보(master data) · 동적 QR · 모바일 출퇴근 · 정합성 검증 · 룰 엔진
// ---------------------------------------------------------------------------
export function migrate() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS departments (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 현장: 좌표, QR 인증 반경, 단말기 매핑
    CREATE TABLE IF NOT EXISTS sites (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      name          TEXT NOT NULL,
      latitude      REAL NOT NULL,
      longitude     REAL NOT NULL,
      qr_radius_m   INTEGER NOT NULL DEFAULT 150,  -- QR 인증 허용 반경(m)
      terminal_id   TEXT,                          -- 출입통제 단말기 매핑
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 직원: 부서/현장/관리자/근무제도 연결
    CREATE TABLE IF NOT EXISTS employees (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_no   TEXT UNIQUE NOT NULL,
      name          TEXT NOT NULL,
      department_id INTEGER REFERENCES departments(id),
      site_id       INTEGER REFERENCES sites(id),
      manager_id    INTEGER REFERENCES employees(id),
      role          TEXT NOT NULL DEFAULT 'employee', -- employee | manager | admin | labor
      device_id     TEXT,                              -- 등록된 기기 ID
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 근무제도/기준: 법정근로, 연장, 휴게, 야간/휴일
    CREATE TABLE IF NOT EXISTS work_policies (
      id                  INTEGER PRIMARY KEY AUTOINCREMENT,
      name                TEXT NOT NULL,
      daily_regular_min   INTEGER NOT NULL DEFAULT 480,   -- 일 법정근로(분) = 8h
      weekly_regular_min  INTEGER NOT NULL DEFAULT 2400,  -- 주 법정근로(분) = 40h
      weekly_max_min      INTEGER NOT NULL DEFAULT 3120,  -- 주 상한(분) = 52h
      break_after_4h_min  INTEGER NOT NULL DEFAULT 30,    -- 4시간 근무 시 휴게(분)
      break_after_8h_min  INTEGER NOT NULL DEFAULT 60,    -- 8시간 근무 시 휴게(분)
      night_start         TEXT NOT NULL DEFAULT '22:00',
      night_end           TEXT NOT NULL DEFAULT '06:00',
      created_at          TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 교대조
    CREATE TABLE IF NOT EXISTS shifts (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      start_time  TEXT NOT NULL,  -- 'HH:MM'
      end_time    TEXT NOT NULL,
      break_min   INTEGER NOT NULL DEFAULT 60
    );

    -- 근무 스케줄(일자별)
    CREATE TABLE IF NOT EXISTS schedules (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id  INTEGER NOT NULL REFERENCES employees(id),
      work_date    TEXT NOT NULL,   -- 'YYYY-MM-DD'
      shift_id     INTEGER REFERENCES shifts(id),
      planned_in   TEXT,            -- ISO datetime
      planned_out  TEXT,
      UNIQUE(employee_id, work_date)
    );

    -- 휴가/출장/외근
    CREATE TABLE IF NOT EXISTS leaves (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id  INTEGER NOT NULL REFERENCES employees(id),
      leave_type   TEXT NOT NULL,  -- annual | sick | business_trip | field_work
      start_date   TEXT NOT NULL,
      end_date     TEXT NOT NULL,
      approved     INTEGER NOT NULL DEFAULT 1
    );

    -- 동적 QR 토큰: 유효시간/단말기/일회성(재사용 방지)
    CREATE TABLE IF NOT EXISTS qr_tokens (
      token       TEXT PRIMARY KEY,
      site_id     INTEGER NOT NULL REFERENCES sites(id),
      issued_at   TEXT NOT NULL DEFAULT (datetime('now')),
      expires_at  TEXT NOT NULL,
      used_at     TEXT,                  -- NULL = 미사용; 캡처 재사용 방지
      used_by     INTEGER REFERENCES employees(id)
    );

    -- 출퇴근 원본 이벤트(수정 불가, 정합성/룰엔진 입력)
    CREATE TABLE IF NOT EXISTS attendance_events (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id  INTEGER NOT NULL REFERENCES employees(id),
      site_id      INTEGER REFERENCES sites(id),
      event_type   TEXT NOT NULL,        -- check_in | check_out
      source       TEXT NOT NULL,        -- qr | access_terminal | manual
      event_time   TEXT NOT NULL,        -- ISO datetime
      latitude     REAL,
      longitude    REAL,
      distance_m   REAL,                 -- 현장 좌표와의 거리
      device_id    TEXT,
      wifi_ssid    TEXT,
      qr_token     TEXT,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 출입통제 단말기 기록(지문/안면/카드/모바일)
    CREATE TABLE IF NOT EXISTS access_logs (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id  INTEGER REFERENCES employees(id),
      terminal_id  TEXT,
      method       TEXT NOT NULL,        -- fingerprint | face | card | mobile
      direction    TEXT NOT NULL,        -- in | out
      event_time   TEXT NOT NULL,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 정합성 검증/룰엔진/AI 후보가 만들어내는 이상 후보
    -- (확정이 아닌 '위험 후보 / 검토 필요')
    CREATE TABLE IF NOT EXISTS anomalies (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id  INTEGER REFERENCES employees(id),
      site_id      INTEGER REFERENCES sites(id),
      work_date    TEXT,
      category     TEXT NOT NULL,        -- integrity | rule | ai
      code         TEXT NOT NULL,        -- e.g. MISSING_CHECK_OUT, WEEKLY_OVER_52H
      severity     TEXT NOT NULL,        -- info | warning | critical
      message      TEXT NOT NULL,
      evidence     TEXT,                 -- JSON 근거
      status       TEXT NOT NULL DEFAULT 'new', -- new|reviewing|employee_requested|payroll_review|labor_review|done
      assignee_id  INTEGER REFERENCES employees(id),
      detected_at  TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(employee_id, work_date, code)
    );

    -- 조치 이력(담당자 코멘트 포함)
    CREATE TABLE IF NOT EXISTS anomaly_actions (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      anomaly_id   INTEGER NOT NULL REFERENCES anomalies(id),
      actor_id     INTEGER REFERENCES employees(id),
      from_status  TEXT,
      to_status    TEXT NOT NULL,
      comment      TEXT,
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 원본 vs 수정 근태 분리 보관(수정 이력)
    CREATE TABLE IF NOT EXISTS attendance_corrections (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id   INTEGER NOT NULL REFERENCES employees(id),
      work_date     TEXT NOT NULL,
      original_in   TEXT,
      original_out  TEXT,
      corrected_in  TEXT,
      corrected_out TEXT,
      reason        TEXT,
      corrected_by  INTEGER REFERENCES employees(id),
      created_at    TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 연장/휴일근로 승인
    CREATE TABLE IF NOT EXISTS overtime_approvals (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id  INTEGER NOT NULL REFERENCES employees(id),
      work_date    TEXT NOT NULL,
      kind         TEXT NOT NULL DEFAULT 'overtime', -- overtime | holiday | night
      approved     INTEGER NOT NULL DEFAULT 1,
      approved_by  INTEGER REFERENCES employees(id),
      created_at   TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(employee_id, work_date, kind)
    );

    -- 직원 이의제기
    CREATE TABLE IF NOT EXISTS disputes (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id  INTEGER NOT NULL REFERENCES employees(id),
      work_date    TEXT,
      dispute_type TEXT NOT NULL,   -- missing_checkin | missing_checkout | overtime | break
      message      TEXT,
      status       TEXT NOT NULL DEFAULT 'new',
      created_at   TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- 감사 로그(조회/다운로드/AI 질의)
    CREATE TABLE IF NOT EXISTS audit_logs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      actor       TEXT,
      action      TEXT NOT NULL,
      target      TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_events_emp_time ON attendance_events(employee_id, event_time);
    CREATE INDEX IF NOT EXISTS idx_anom_status ON anomalies(status);
    CREATE INDEX IF NOT EXISTS idx_sched_emp_date ON schedules(employee_id, work_date);
  `);
}

migrate();
