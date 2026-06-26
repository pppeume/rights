// 분석 엔진: DB 데이터를 순수 함수(integrity/rules)에 연결하고
// 이상 후보(anomalies)를 upsert 한다. AI 판단이 아닌 '검토 필요' 후보.
import { db } from './db.js';
import { buildDayRecord, checkIntegrity } from './integrity.js';
import { evaluateDay, evaluateWeekly, DEFAULT_POLICY } from './rules.js';
import { minutesBetween } from './time.js';

function activePolicy() {
  return db.prepare(`SELECT * FROM work_policies ORDER BY id LIMIT 1`).get() || DEFAULT_POLICY;
}

function eventsFor(employeeId, workDate) {
  return db
    .prepare(
      `SELECT * FROM attendance_events
       WHERE employee_id = ? AND date(event_time) = ?
       ORDER BY event_time`
    )
    .all(employeeId, workDate);
}

function isApproved(employeeId, workDate, kind) {
  const row = db
    .prepare(
      `SELECT approved FROM overtime_approvals
       WHERE employee_id = ? AND work_date = ? AND kind = ?`
    )
    .get(employeeId, workDate, kind);
  return !!(row && row.approved);
}

/** 하루 근무 요약(룰 입력) 생성 */
export function summarizeDay(employeeId, workDate) {
  const events = eventsFor(employeeId, workDate);
  const rec = buildDayRecord(events);
  const sched = db
    .prepare(`SELECT * FROM schedules WHERE employee_id = ? AND work_date = ?`)
    .get(employeeId, workDate);
  let breakMin = 0;
  if (sched?.shift_id) {
    const shift = db.prepare(`SELECT break_min FROM shifts WHERE id = ?`).get(sched.shift_id);
    breakMin = shift?.break_min ?? 0;
  }
  let workedMin = 0;
  if (rec.firstIn && rec.lastOut) {
    const gross = minutesBetween(rec.firstIn, rec.lastOut);
    workedMin = Math.max(0, gross - breakMin);
  }
  return {
    employeeId,
    workDate,
    workedMin,
    breakMin,
    firstIn: rec.firstIn,
    lastOut: rec.lastOut,
    overtimeApproved: isApproved(employeeId, workDate, 'overtime'),
    holidayApproved: isApproved(employeeId, workDate, 'holiday'),
    events,
  };
}

function onLeave(employeeId, workDate) {
  const row = db
    .prepare(
      `SELECT 1 FROM leaves
       WHERE employee_id = ? AND ? BETWEEN start_date AND end_date AND approved = 1`
    )
    .get(employeeId, workDate);
  return !!row;
}

function upsertAnomaly(a) {
  db.prepare(
    `INSERT INTO anomalies (employee_id, site_id, work_date, category, code, severity, message, evidence)
     VALUES (@employeeId, @siteId, @workDate, @category, @code, @severity, @message, @evidence)
     ON CONFLICT(employee_id, work_date, code) DO UPDATE SET
       severity = excluded.severity,
       message  = excluded.message,
       evidence = excluded.evidence`
  ).run({
    employeeId: a.employeeId ?? null,
    siteId: a.siteId ?? null,
    workDate: a.workDate ?? null,
    category: a.category,
    code: a.code,
    severity: a.severity,
    message: a.message,
    evidence: a.evidence ? JSON.stringify(a.evidence) : null,
  });
}

/** 한 직원의 한 날짜를 분석(정합성 + 일 룰) */
export function analyzeEmployeeDay(employeeId, workDate) {
  const policy = activePolicy();
  const emp = db.prepare(`SELECT site_id FROM employees WHERE id = ?`).get(employeeId);
  const site = emp?.site_id
    ? db.prepare(`SELECT qr_radius_m FROM sites WHERE id = ?`).get(emp.site_id)
    : null;
  const events = eventsFor(employeeId, workDate);
  const hasSchedule = !!db
    .prepare(`SELECT 1 FROM schedules WHERE employee_id = ? AND work_date = ?`)
    .get(employeeId, workDate);

  const found = [];
  found.push(
    ...checkIntegrity({
      employeeId,
      workDate,
      events,
      hasSchedule,
      onLeave: onLeave(employeeId, workDate),
      siteRadiusM: site?.qr_radius_m ?? null,
    })
  );
  found.push(...evaluateDay(summarizeDay(employeeId, workDate), policy));
  found.forEach((a) => upsertAnomaly({ ...a, siteId: emp?.site_id }));
  return found;
}

/** 한 직원의 날짜 범위 분석(정합성 + 일 룰 + 주 룰) */
export function analyzeEmployeeRange(employeeId, dates) {
  const policy = activePolicy();
  const all = [];
  for (const d of dates) all.push(...analyzeEmployeeDay(employeeId, d));
  const days = dates.map((d) => summarizeDay(employeeId, d));
  const weekly = evaluateWeekly(employeeId, days, policy);
  weekly.forEach((a) => upsertAnomaly(a));
  return [...all, ...weekly];
}

/** 모든 직원을 날짜 범위로 분석 (배치) */
export function analyzeAll(dates) {
  const emps = db.prepare(`SELECT id FROM employees WHERE role = 'employee'`).all();
  let count = 0;
  for (const e of emps) count += analyzeEmployeeRange(e.id, dates).length;
  return { employees: emps.length, anomalies: count };
}
