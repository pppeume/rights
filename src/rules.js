// 룰 엔진 (순수 함수)
//   일 8시간 초과, 주 40/52시간 근접·초과,
//   4/8시간 휴게 미확인, 미승인 연장·야간·휴일근로 후보
import { isoWeekKey, nightMinutes, isWeekend } from './time.js';

const DEFAULT_POLICY = {
  daily_regular_min: 480, // 8h
  weekly_regular_min: 2400, // 40h
  weekly_max_min: 3120, // 52h
  break_after_4h_min: 30,
  break_after_8h_min: 60,
  night_start: '22:00',
  night_end: '06:00',
};

const WEEKLY_NEAR_RATIO = 0.95; // 52h의 95% 이상이면 '근접'

/**
 * 하루 근무 요약을 받아 일/휴게/야간/휴일 룰을 평가.
 * day = {
 *   employeeId, workDate, workedMin, breakMin,
 *   firstIn, lastOut, overtimeApproved:boolean, holidayApproved:boolean
 * }
 */
export function evaluateDay(day, policy = DEFAULT_POLICY) {
  const out = [];
  const push = (code, severity, message, evidence) =>
    out.push({
      employeeId: day.employeeId,
      workDate: day.workDate,
      category: 'rule',
      code,
      severity,
      message,
      evidence,
    });

  // 일 8시간 초과
  if (day.workedMin > policy.daily_regular_min) {
    push('DAILY_OVER_8H', 'warning', '일 8시간 초과 근로', {
      worked_min: day.workedMin,
      limit_min: policy.daily_regular_min,
    });
    if (!day.overtimeApproved)
      push('UNAPPROVED_OVERTIME', 'critical', '미승인 연장근로 후보', {
        worked_min: day.workedMin,
        regular_min: policy.daily_regular_min,
      });
  }

  // 휴게시간 미확인 (4h 초과 → 30분, 8h 초과 → 60분)
  if (day.workedMin > 480 && day.breakMin < policy.break_after_8h_min) {
    push('BREAK_MISSING_8H', 'warning', '8시간 초과 근무 대비 휴게시간 미확인', {
      worked_min: day.workedMin,
      break_min: day.breakMin,
      required_min: policy.break_after_8h_min,
    });
  } else if (day.workedMin > 240 && day.breakMin < policy.break_after_4h_min) {
    push('BREAK_MISSING_4H', 'warning', '4시간 초과 근무 대비 휴게시간 미확인', {
      worked_min: day.workedMin,
      break_min: day.breakMin,
      required_min: policy.break_after_4h_min,
    });
  }

  // 야간근로 후보
  if (day.firstIn && day.lastOut) {
    const nm = nightMinutes(day.firstIn, day.lastOut, policy.night_start, policy.night_end);
    if (nm > 0)
      push('NIGHT_WORK', day.overtimeApproved ? 'info' : 'warning', '야간근로 발생', {
        night_min: nm,
      });
  }

  // 휴일근로 후보
  if (isWeekend(day.workDate) && day.workedMin > 0 && !day.holidayApproved) {
    push('HOLIDAY_WORK', 'warning', '미승인 휴일근로 후보', {
      worked_min: day.workedMin,
    });
  }

  return out;
}

/**
 * 한 직원의 여러 날을 주 단위로 집계하여 주 40/52시간 룰 평가.
 * days: evaluateDay 입력과 동일한 배열.
 */
export function evaluateWeekly(employeeId, days, policy = DEFAULT_POLICY) {
  const byWeek = new Map();
  for (const d of days) {
    const key = isoWeekKey(d.workDate);
    byWeek.set(key, (byWeek.get(key) || 0) + (d.workedMin || 0));
  }

  const out = [];
  const near = Math.round(policy.weekly_max_min * WEEKLY_NEAR_RATIO);
  for (const [week, total] of byWeek) {
    const push = (code, severity, message) =>
      out.push({
        employeeId,
        workDate: week,
        category: 'rule',
        code,
        severity,
        message,
        evidence: { week, total_min: total, limit_min: policy.weekly_max_min },
      });

    if (total > policy.weekly_max_min) {
      push('WEEKLY_OVER_52H', 'critical', `주 52시간 초과 (${(total / 60).toFixed(1)}h)`);
    } else if (total >= near) {
      push('WEEKLY_NEAR_52H', 'warning', `주 52시간 근접 (${(total / 60).toFixed(1)}h)`);
    }
    if (total > policy.weekly_regular_min) {
      push('WEEKLY_OVER_40H', 'info', `주 40시간 초과 (${(total / 60).toFixed(1)}h)`);
    }
  }
  return out;
}

export { DEFAULT_POLICY };
