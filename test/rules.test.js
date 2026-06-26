import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDay, evaluateWeekly, DEFAULT_POLICY } from '../src/rules.js';

const codes = (arr) => arr.map((a) => a.code);

test('일 8시간 초과 + 미승인 연장근로 후보', () => {
  const out = evaluateDay({
    employeeId: 1, workDate: '2026-06-22',
    workedMin: 600, breakMin: 60,
    firstIn: '2026-06-22T09:00:00Z', lastOut: '2026-06-22T20:00:00Z',
    overtimeApproved: false, holidayApproved: false,
  });
  assert.ok(codes(out).includes('DAILY_OVER_8H'));
  assert.ok(codes(out).includes('UNAPPROVED_OVERTIME'));
});

test('승인된 연장근로는 미승인 후보를 만들지 않는다', () => {
  const out = evaluateDay({
    employeeId: 1, workDate: '2026-06-22',
    workedMin: 600, breakMin: 60,
    firstIn: '2026-06-22T09:00:00Z', lastOut: '2026-06-22T20:00:00Z',
    overtimeApproved: true, holidayApproved: false,
  });
  assert.ok(codes(out).includes('DAILY_OVER_8H'));
  assert.ok(!codes(out).includes('UNAPPROVED_OVERTIME'));
});

test('8시간 초과인데 휴게 미확인', () => {
  const out = evaluateDay({
    employeeId: 1, workDate: '2026-06-22',
    workedMin: 540, breakMin: 0,
    firstIn: '2026-06-22T09:00:00Z', lastOut: '2026-06-22T18:00:00Z',
    overtimeApproved: true, holidayApproved: false,
  });
  assert.ok(codes(out).includes('BREAK_MISSING_8H'));
});

test('정상 8시간 근무는 일 룰 위반 없음', () => {
  const out = evaluateDay({
    employeeId: 1, workDate: '2026-06-22',
    workedMin: 480, breakMin: 60,
    firstIn: '2026-06-22T09:00:00Z', lastOut: '2026-06-22T18:00:00Z',
    overtimeApproved: false, holidayApproved: false,
  });
  assert.deepEqual(codes(out), []);
});

test('주 52시간 초과 탐지', () => {
  const days = Array.from({ length: 5 }, (_, i) => ({
    workDate: `2026-06-2${2 + i}`, workedMin: 720, // 12h * 5 = 60h
  }));
  const out = evaluateWeekly(1, days, DEFAULT_POLICY);
  assert.ok(codes(out).includes('WEEKLY_OVER_52H'));
});

test('주 52시간 근접 탐지(95% 이상)', () => {
  // 50h = 3000min, near = 3120*0.95 = 2964
  const days = [{ workDate: '2026-06-22', workedMin: 3000 }];
  const out = evaluateWeekly(1, days, DEFAULT_POLICY);
  assert.ok(codes(out).includes('WEEKLY_NEAR_52H'));
  assert.ok(!codes(out).includes('WEEKLY_OVER_52H'));
});

test('주말 미승인 휴일근로 후보', () => {
  const out = evaluateDay({
    employeeId: 1, workDate: '2026-06-27', // 토요일
    workedMin: 300, breakMin: 30,
    firstIn: '2026-06-27T09:00:00Z', lastOut: '2026-06-27T14:30:00Z',
    overtimeApproved: false, holidayApproved: false,
  });
  assert.ok(codes(out).includes('HOLIDAY_WORK'));
});
