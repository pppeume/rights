import express from 'express';
import QRCode from 'qrcode';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from './db.js';
import { issueToken, consumeToken, DEFAULT_TTL_SECONDS } from './qr.js';
import { distanceMeters } from './geo.js';
import { analyzeEmployeeDay, analyzeEmployeeRange, analyzeAll } from './analysis.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json());

// 감사 로그(조회/다운로드/AI 질의 기록)
function audit(actor, action, target) {
  db.prepare(`INSERT INTO audit_logs (actor, action, target) VALUES (?, ?, ?)`).run(
    actor ?? 'anonymous',
    action,
    target ?? null
  );
}

const ok = (res, data) => res.json({ ok: true, data });
const fail = (res, code, msg) => res.status(code).json({ ok: false, error: msg });

// --------------------------- 기준정보(master data) ---------------------------
const tables = {
  departments: ['name'],
  sites: ['name', 'latitude', 'longitude', 'qr_radius_m', 'terminal_id'],
  employees: ['employee_no', 'name', 'department_id', 'site_id', 'manager_id', 'role', 'device_id'],
  shifts: ['name', 'start_time', 'end_time', 'break_min'],
  schedules: ['employee_id', 'work_date', 'shift_id', 'planned_in', 'planned_out'],
  leaves: ['employee_id', 'leave_type', 'start_date', 'end_date', 'approved'],
  work_policies: [
    'name', 'daily_regular_min', 'weekly_regular_min', 'weekly_max_min',
    'break_after_4h_min', 'break_after_8h_min', 'night_start', 'night_end',
  ],
  overtime_approvals: ['employee_id', 'work_date', 'kind', 'approved', 'approved_by'],
};

for (const [name, cols] of Object.entries(tables)) {
  app.get(`/api/${name}`, (req, res) => {
    audit(req.query.actor, 'read', name);
    ok(res, db.prepare(`SELECT * FROM ${name} ORDER BY id`).all());
  });
  app.post(`/api/${name}`, (req, res) => {
    const vals = cols.map((c) => req.body[c] ?? null);
    try {
      const placeholders = cols.map(() => '?').join(', ');
      const info = db
        .prepare(`INSERT INTO ${name} (${cols.join(', ')}) VALUES (${placeholders})`)
        .run(...vals);
      audit(req.body.actor, 'create', `${name}#${info.lastInsertRowid}`);
      ok(res, db.prepare(`SELECT * FROM ${name} WHERE id = ?`).get(info.lastInsertRowid));
    } catch (e) {
      fail(res, 400, e.message);
    }
  });
}

// --------------------------- 동적 QR ---------------------------
// 현장 단말기/키오스크가 호출: 짧은 유효시간의 토큰 + QR 이미지 발급
app.get('/api/qr/:siteId/issue', async (req, res) => {
  const site = db.prepare(`SELECT * FROM sites WHERE id = ?`).get(req.params.siteId);
  if (!site) return fail(res, 404, 'site not found');
  const ttl = Number(req.query.ttl) || DEFAULT_TTL_SECONDS;
  const t = issueToken(site.id, ttl);
  const base = `${req.protocol}://${req.get('host')}`;
  const url = `${base}/mobile.html?site=${site.id}&token=${t.token}`;
  const image = await QRCode.toDataURL(url, { margin: 1, width: 280 });
  ok(res, { ...t, url, image, site: { id: site.id, name: site.name } });
});

// --------------------------- 모바일 체크인/체크아웃 ---------------------------
function recordPunch(req, res, eventType) {
  const { employeeId, siteId, token, latitude, longitude, deviceId, wifiSsid } = req.body;
  const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(employeeId);
  if (!emp) return fail(res, 404, 'employee not found');
  const site = db.prepare(`SELECT * FROM sites WHERE id = ?`).get(siteId);
  if (!site) return fail(res, 404, 'site not found');

  // QR 일회성 검증(캡처 재사용 방지)
  const consumed = consumeToken(token, site.id, emp.id);
  if (!consumed.ok) return fail(res, 400, `QR invalid: ${consumed.reason}`);

  // 위치 검증
  let distance = null;
  if (latitude != null && longitude != null) {
    distance = distanceMeters(latitude, longitude, site.latitude, site.longitude);
  }

  // 기기 ID 검증(등록 기기와 다르면 부정 인증 의심 후보로 남김)
  const deviceMismatch = emp.device_id && deviceId && emp.device_id !== deviceId;

  const eventTime = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO attendance_events
       (employee_id, site_id, event_type, source, event_time, latitude, longitude, distance_m, device_id, wifi_ssid, qr_token)
       VALUES (?, ?, ?, 'qr', ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(emp.id, site.id, eventType, eventTime, latitude ?? null, longitude ?? null,
         distance, deviceId ?? null, wifiSsid ?? null, token);

  if (deviceMismatch) {
    db.prepare(
      `INSERT OR IGNORE INTO anomalies (employee_id, site_id, work_date, category, code, severity, message, evidence)
       VALUES (?, ?, date(?), 'integrity', 'DEVICE_MISMATCH', 'critical', '등록되지 않은 기기에서 인증', ?)`
    ).run(emp.id, site.id, eventTime, JSON.stringify({ registered: emp.device_id, used: deviceId }));
  }

  audit(emp.employee_no, eventType, `site#${site.id}`);

  // 즉시 정합성/룰 재평가
  const workDate = eventTime.slice(0, 10);
  const anomalies = analyzeEmployeeDay(emp.id, workDate);

  ok(res, {
    event: db.prepare(`SELECT * FROM attendance_events WHERE id = ?`).get(info.lastInsertRowid),
    distance_m: distance,
    within_radius: distance == null ? null : distance <= site.qr_radius_m,
    device_mismatch: !!deviceMismatch,
    anomalies_after: anomalies.length,
  });
}

app.post('/api/checkin', (req, res) => recordPunch(req, res, 'check_in'));
app.post('/api/checkout', (req, res) => recordPunch(req, res, 'check_out'));

// --------------------------- 출입통제 단말기 연동 ---------------------------
app.post('/api/access-logs', (req, res) => {
  const { employeeId, terminalId, method, direction, eventTime } = req.body;
  const info = db
    .prepare(
      `INSERT INTO access_logs (employee_id, terminal_id, method, direction, event_time)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(employeeId ?? null, terminalId ?? null, method, direction, eventTime || new Date().toISOString());
  ok(res, db.prepare(`SELECT * FROM access_logs WHERE id = ?`).get(info.lastInsertRowid));
});

// 출입기록 vs 근태기록 불일치 탐지(같은 날 출입은 있는데 근태 이벤트 없음 등)
app.get('/api/reconcile/:employeeId/:date', (req, res) => {
  const { employeeId, date } = req.params;
  const att = db
    .prepare(`SELECT COUNT(*) n FROM attendance_events WHERE employee_id = ? AND date(event_time) = ?`)
    .get(employeeId, date).n;
  const acc = db
    .prepare(`SELECT COUNT(*) n FROM access_logs WHERE employee_id = ? AND date(event_time) = ?`)
    .get(employeeId, date).n;
  const mismatch = (att === 0 && acc > 0) || (att > 0 && acc === 0);
  ok(res, { attendance_events: att, access_logs: acc, mismatch });
});

// --------------------------- 출퇴근 이벤트 조회 ---------------------------
app.get('/api/attendance/:employeeId', (req, res) => {
  audit(req.query.actor, 'read', `attendance/${req.params.employeeId}`);
  ok(res, db
    .prepare(`SELECT * FROM attendance_events WHERE employee_id = ? ORDER BY event_time DESC LIMIT 200`)
    .all(req.params.employeeId));
});

// --------------------------- 분석 실행 ---------------------------
function datesInRange(from, to) {
  const out = [];
  for (let d = new Date(from + 'T00:00:00Z'); d <= new Date(to + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + 1))
    out.push(d.toISOString().slice(0, 10));
  return out;
}

app.post('/api/analyze', (req, res) => {
  const { from, to, employeeId } = req.body;
  if (!from || !to) return fail(res, 400, 'from/to required (YYYY-MM-DD)');
  const dates = datesInRange(from, to);
  const result = employeeId
    ? { anomalies: analyzeEmployeeRange(employeeId, dates).length }
    : analyzeAll(dates);
  audit(req.body.actor, 'analyze', `${from}..${to}`);
  ok(res, result);
});

// --------------------------- 이상 후보 / 조치 워크플로우 ---------------------------
app.get('/api/anomalies', (req, res) => {
  const { status, severity, code } = req.query;
  let sql = `SELECT a.*, e.name emp_name, e.employee_no, s.name site_name
             FROM anomalies a
             LEFT JOIN employees e ON e.id = a.employee_id
             LEFT JOIN sites s ON s.id = a.site_id WHERE 1=1`;
  const args = [];
  if (status) { sql += ` AND a.status = ?`; args.push(status); }
  if (severity) { sql += ` AND a.severity = ?`; args.push(severity); }
  if (code) { sql += ` AND a.code = ?`; args.push(code); }
  sql += ` ORDER BY CASE a.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, a.detected_at DESC`;
  ok(res, db.prepare(sql).all(...args));
});

const STATUSES = ['new', 'reviewing', 'employee_requested', 'payroll_review', 'labor_review', 'done'];
app.post('/api/anomalies/:id/action', (req, res) => {
  const { toStatus, comment, actorId } = req.body;
  if (!STATUSES.includes(toStatus)) return fail(res, 400, `status must be one of ${STATUSES.join(', ')}`);
  const a = db.prepare(`SELECT * FROM anomalies WHERE id = ?`).get(req.params.id);
  if (!a) return fail(res, 404, 'anomaly not found');
  db.prepare(`UPDATE anomalies SET status = ?, assignee_id = ? WHERE id = ?`)
    .run(toStatus, actorId ?? a.assignee_id, a.id);
  db.prepare(
    `INSERT INTO anomaly_actions (anomaly_id, actor_id, from_status, to_status, comment)
     VALUES (?, ?, ?, ?, ?)`
  ).run(a.id, actorId ?? null, a.status, toStatus, comment ?? null);
  ok(res, db.prepare(`SELECT * FROM anomalies WHERE id = ?`).get(a.id));
});

app.get('/api/anomalies/:id/actions', (req, res) => {
  ok(res, db.prepare(`SELECT * FROM anomaly_actions WHERE anomaly_id = ? ORDER BY created_at`).all(req.params.id));
});

// --------------------------- 직원 이의제기 ---------------------------
app.post('/api/disputes', (req, res) => {
  const { employeeId, workDate, disputeType, message } = req.body;
  const info = db
    .prepare(`INSERT INTO disputes (employee_id, work_date, dispute_type, message) VALUES (?, ?, ?, ?)`)
    .run(employeeId, workDate ?? null, disputeType, message ?? null);
  ok(res, db.prepare(`SELECT * FROM disputes WHERE id = ?`).get(info.lastInsertRowid));
});
app.get('/api/disputes', (req, res) =>
  ok(res, db.prepare(`SELECT * FROM disputes ORDER BY created_at DESC`).all()));

// --------------------------- 관리자 대시보드 ---------------------------
app.get('/api/dashboard', (req, res) => {
  const today = req.query.date || new Date().toISOString().slice(0, 10);
  const count = (where, ...args) =>
    db.prepare(`SELECT COUNT(*) n FROM anomalies WHERE ${where}`).get(...args).n;

  const byCode = (codes) =>
    db.prepare(
      `SELECT a.*, e.name emp_name, e.employee_no FROM anomalies a
       LEFT JOIN employees e ON e.id = a.employee_id
       WHERE a.code IN (${codes.map(() => '?').join(',')}) AND a.status != 'done'
       ORDER BY a.detected_at DESC`
    ).all(...codes);

  audit(req.query.actor, 'read', 'dashboard');
  ok(res, {
    date: today,
    summary: {
      critical_open: count(`severity = 'critical' AND status != 'done'`),
      warning_open: count(`severity = 'warning' AND status != 'done'`),
      total_open: count(`status != 'done'`),
    },
    weekly_52h_near: byCode(['WEEKLY_NEAR_52H', 'WEEKLY_OVER_52H']),
    break_unconfirmed: byCode(['BREAK_MISSING_4H', 'BREAK_MISSING_8H']),
    unapproved_overtime: byCode(['UNAPPROVED_OVERTIME']),
    today_risks: db.prepare(
      `SELECT a.*, e.name emp_name FROM anomalies a
       LEFT JOIN employees e ON e.id = a.employee_id
       WHERE a.severity IN ('critical','warning') AND a.status != 'done'
       ORDER BY CASE a.severity WHEN 'critical' THEN 0 ELSE 1 END, a.detected_at DESC LIMIT 50`
    ).all(),
  });
});

// --------------------------- 증빙 리포트(직원별) ---------------------------
app.get('/api/report/:employeeId', (req, res) => {
  const emp = db.prepare(`SELECT * FROM employees WHERE id = ?`).get(req.params.employeeId);
  if (!emp) return fail(res, 404, 'employee not found');
  audit(req.query.actor, 'download', `report/${emp.id}`);
  ok(res, {
    employee: emp,
    attendance_events: db.prepare(
      `SELECT * FROM attendance_events WHERE employee_id = ? ORDER BY event_time`
    ).all(emp.id),
    access_logs: db.prepare(`SELECT * FROM access_logs WHERE employee_id = ? ORDER BY event_time`).all(emp.id),
    overtime_approvals: db.prepare(`SELECT * FROM overtime_approvals WHERE employee_id = ?`).all(emp.id),
    corrections: db.prepare(`SELECT * FROM attendance_corrections WHERE employee_id = ?`).all(emp.id),
    anomalies: db.prepare(`SELECT * FROM anomalies WHERE employee_id = ? ORDER BY detected_at`).all(emp.id),
  });
});

app.get('/api/health', (req, res) => ok(res, { status: 'up', time: new Date().toISOString() }));

// 정적 프론트엔드
app.use(express.static(join(__dirname, '..', 'public')));

const PORT = process.env.PORT || 3000;
if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => console.log(`rights-attendance listening on :${PORT}`));
}

export { app };
