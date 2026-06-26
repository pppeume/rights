// 데모용 기준정보 + 출퇴근 이벤트 시드
import { db, migrate } from './db.js';
import { analyzeAll } from './analysis.js';

migrate();

const reset = db.transaction(() => {
  for (const t of [
    'anomaly_actions', 'anomalies', 'attendance_corrections', 'disputes',
    'overtime_approvals', 'access_logs', 'attendance_events', 'qr_tokens',
    'schedules', 'leaves', 'employees', 'shifts', 'sites', 'departments',
    'work_policies', 'audit_logs',
  ]) {
    db.prepare(`DELETE FROM ${t}`).run();
  }

  db.prepare(`INSERT INTO work_policies (name) VALUES ('표준 근무제')`).run();

  const dev = db.prepare(`INSERT INTO departments (name) VALUES ('개발팀')`).run().lastInsertRowid;
  const ops = db.prepare(`INSERT INTO departments (name) VALUES ('현장운영팀')`).run().lastInsertRowid;

  // 서울시청 / 부산현장
  const siteA = db.prepare(
    `INSERT INTO sites (name, latitude, longitude, qr_radius_m, terminal_id)
     VALUES ('서울 본사', 37.5663, 126.9779, 150, 'TERM-SEOUL-01')`
  ).run().lastInsertRowid;
  const siteB = db.prepare(
    `INSERT INTO sites (name, latitude, longitude, qr_radius_m, terminal_id)
     VALUES ('부산 현장', 35.1796, 129.0756, 200, 'TERM-BUSAN-01')`
  ).run().lastInsertRowid;

  const day = db.prepare(`INSERT INTO shifts (name, start_time, end_time, break_min) VALUES ('주간조', '09:00', '18:00', 60)`).run().lastInsertRowid;
  const night = db.prepare(`INSERT INTO shifts (name, start_time, end_time, break_min) VALUES ('야간조', '22:00', '07:00', 60)`).run().lastInsertRowid;

  const mgr = db.prepare(
    `INSERT INTO employees (employee_no, name, department_id, site_id, role, device_id)
     VALUES ('M001', '김관리', ?, ?, 'manager', 'mgr-device')`
  ).run(ops, siteA).lastInsertRowid;

  const emps = [
    ['E001', '이근로', dev, siteA, 'dev-001'],
    ['E002', '박야근', dev, siteA, 'dev-002'],
    ['E003', '최현장', ops, siteB, 'dev-003'],
  ].map(([no, name, deptId, siteId, device]) =>
    db.prepare(
      `INSERT INTO employees (employee_no, name, department_id, site_id, manager_id, role, device_id)
       VALUES (?, ?, ?, ?, ?, 'employee', ?)`
    ).run(no, name, deptId, siteId, mgr, device).lastInsertRowid
  );

  // 스케줄: 6/22(월)~6/26(금)
  const dates = ['2026-06-22', '2026-06-23', '2026-06-24', '2026-06-25', '2026-06-26'];
  for (const e of emps)
    for (const d of dates)
      db.prepare(`INSERT INTO schedules (employee_id, work_date, shift_id) VALUES (?, ?, ?)`).run(e, d, day);

  const mkEvent = (empId, siteId, type, iso, distance = 10, device = null) =>
    db.prepare(
      `INSERT INTO attendance_events (employee_id, site_id, event_type, source, event_time, latitude, longitude, distance_m, device_id)
       VALUES (?, ?, ?, 'qr', ?, NULL, NULL, ?, ?)`
    ).run(empId, siteId, type, iso, distance, device);

  // E001: 정상 8~9시간 근무
  for (const d of dates) {
    mkEvent(emps[0], siteA, 'check_in', `${d}T09:00:00.000Z`);
    mkEvent(emps[0], siteA, 'check_out', `${d}T18:05:00.000Z`);
  }

  // E002: 장시간 근로 → 주 52시간 초과 유발 (휴게 60 가정 시 일 ~12h)
  for (const d of dates) {
    mkEvent(emps[1], siteA, 'check_in', `${d}T08:00:00.000Z`);
    mkEvent(emps[1], siteA, 'check_out', `${d}T21:00:00.000Z`); // 13h gross - 60 break = 12h
  }

  // E003: 정합성 이상들 — 퇴근 누락(6/22), 위치 불일치(6/23), 스케줄 외 출근(6/27)
  mkEvent(emps[2], siteB, 'check_in', `2026-06-22T09:00:00.000Z`);
  mkEvent(emps[2], siteB, 'check_in', `2026-06-23T09:00:00.000Z`, 850); // 반경 200m 초과
  mkEvent(emps[2], siteB, 'check_out', `2026-06-23T18:00:00.000Z`, 12);
  mkEvent(emps[2], siteB, 'check_in', `2026-06-27T09:00:00.000Z`); // 스케줄 없는 날(토)
  mkEvent(emps[2], siteB, 'check_out', `2026-06-27T15:00:00.000Z`);

  // E002 의 일부 연장은 승인됨(6/22), 나머지는 미승인 → 후보로 노출
  db.prepare(
    `INSERT INTO overtime_approvals (employee_id, work_date, kind, approved) VALUES (?, '2026-06-22', 'overtime', 1)`
  ).run(emps[1]);

  return { dates };
});

const { dates } = reset();
const all = [...dates, '2026-06-27'];
const result = analyzeAll(all);
console.log('Seed complete.', result);
