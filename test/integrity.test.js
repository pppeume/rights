import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDayRecord, checkIntegrity } from '../src/integrity.js';

const codes = (arr) => arr.map((a) => a.code);

test('시간 역전 탐지', () => {
  const rec = buildDayRecord([
    { event_type: 'check_in', event_time: '2026-06-22T18:00:00Z' },
    { event_type: 'check_out', event_time: '2026-06-22T09:00:00Z' },
  ]);
  assert.ok(codes(rec.issues).includes('TIME_REVERSAL'));
});

test('중복 인증 탐지(3분 이내 동일 타입)', () => {
  const rec = buildDayRecord([
    { event_type: 'check_in', event_time: '2026-06-22T09:00:00Z' },
    { event_type: 'check_in', event_time: '2026-06-22T09:01:00Z' },
  ]);
  assert.ok(codes(rec.issues).includes('DUPLICATE_AUTH'));
});

test('퇴근 누락', () => {
  const out = checkIntegrity({
    employeeId: 1, workDate: '2026-06-22',
    events: [{ event_type: 'check_in', event_time: '2026-06-22T09:00:00Z' }],
    hasSchedule: true, onLeave: false, siteRadiusM: 150,
  });
  assert.ok(codes(out).includes('MISSING_CHECK_OUT'));
});

test('현장 위치 반경 이탈', () => {
  const out = checkIntegrity({
    employeeId: 1, workDate: '2026-06-22',
    events: [
      { event_type: 'check_in', event_time: '2026-06-22T09:00:00Z', distance_m: 900 },
      { event_type: 'check_out', event_time: '2026-06-22T18:00:00Z', distance_m: 10 },
    ],
    hasSchedule: true, onLeave: false, siteRadiusM: 150,
  });
  assert.ok(codes(out).includes('LOCATION_MISMATCH'));
});

test('스케줄 없는 날 출근', () => {
  const out = checkIntegrity({
    employeeId: 1, workDate: '2026-06-27',
    events: [
      { event_type: 'check_in', event_time: '2026-06-27T09:00:00Z', distance_m: 10 },
      { event_type: 'check_out', event_time: '2026-06-27T15:00:00Z', distance_m: 10 },
    ],
    hasSchedule: false, onLeave: false, siteRadiusM: 150,
  });
  assert.ok(codes(out).includes('NO_SCHEDULE_ATTENDANCE'));
});

test('휴가일 출입', () => {
  const out = checkIntegrity({
    employeeId: 1, workDate: '2026-06-23',
    events: [{ event_type: 'check_in', event_time: '2026-06-23T09:00:00Z', distance_m: 10 },
             { event_type: 'check_out', event_time: '2026-06-23T18:00:00Z', distance_m: 10 }],
    hasSchedule: true, onLeave: true, siteRadiusM: 150,
  });
  assert.ok(codes(out).includes('LEAVE_DAY_ATTENDANCE'));
});

test('정상 출퇴근은 이상 없음', () => {
  const out = checkIntegrity({
    employeeId: 1, workDate: '2026-06-22',
    events: [
      { event_type: 'check_in', event_time: '2026-06-22T09:00:00Z', distance_m: 10 },
      { event_type: 'check_out', event_time: '2026-06-22T18:00:00Z', distance_m: 12 },
    ],
    hasSchedule: true, onLeave: false, siteRadiusM: 150,
  });
  assert.deepEqual(codes(out), []);
});
