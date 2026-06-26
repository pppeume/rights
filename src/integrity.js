// 근태 데이터 정합성 검증 (순수 함수)
//   출근 누락, 퇴근 누락, 중복 인증, 시간 역전,
//   스케줄 없는 날 출근, 휴가일 출입, 현장 위치 불일치
import { minutesBetween } from './time.js';

// 같은 종류 인증이 이 간격(분) 이내면 중복 인증으로 간주
const DUP_WINDOW_MIN = 3;

/**
 * 하루치 이벤트를 (in,out) 쌍으로 정리.
 * events: [{event_type:'check_in'|'check_out', event_time, distance_m, ...}]
 * 반환: { firstIn, lastOut, pairs, issues:[{code,...}] }
 */
export function buildDayRecord(events) {
  const sorted = [...events].sort(
    (a, b) => new Date(a.event_time) - new Date(b.event_time)
  );
  const issues = [];
  const ins = sorted.filter((e) => e.event_type === 'check_in');
  const outs = sorted.filter((e) => e.event_type === 'check_out');

  // 중복 인증: 같은 타입이 짧은 간격 연속
  for (let i = 1; i < sorted.length; i++) {
    if (
      sorted[i].event_type === sorted[i - 1].event_type &&
      Math.abs(minutesBetween(sorted[i - 1].event_time, sorted[i].event_time)) <=
        DUP_WINDOW_MIN
    ) {
      issues.push({ code: 'DUPLICATE_AUTH', at: sorted[i].event_time });
    }
  }

  const firstIn = ins[0]?.event_time ?? null;
  const lastOut = outs.length ? outs[outs.length - 1].event_time : null;

  // 시간 역전: 퇴근이 출근보다 빠름
  if (firstIn && lastOut && new Date(lastOut) < new Date(firstIn)) {
    issues.push({ code: 'TIME_REVERSAL', in: firstIn, out: lastOut });
  }

  return { firstIn, lastOut, pairs: { ins, outs }, issues };
}

/**
 * 정합성 검증. 반환: anomaly 후보 배열.
 * ctx = {
 *   employeeId, workDate, events,
 *   hasSchedule:boolean, onLeave:boolean,
 *   siteRadiusM:number|null
 * }
 */
export function checkIntegrity(ctx) {
  const { employeeId, workDate, events, hasSchedule, onLeave, siteRadiusM } = ctx;
  const out = [];
  const push = (code, severity, message, evidence) =>
    out.push({ employeeId, workDate, category: 'integrity', code, severity, message, evidence });

  const day = buildDayRecord(events);

  if (events.length > 0) {
    if (!day.firstIn)
      push('MISSING_CHECK_IN', 'warning', '출근 인증 누락 (퇴근 기록만 존재)', {});
    if (!day.lastOut)
      push('MISSING_CHECK_OUT', 'warning', '퇴근 인증 누락 (출근 기록만 존재)', {});
  }

  for (const iss of day.issues) {
    if (iss.code === 'DUPLICATE_AUTH')
      push('DUPLICATE_AUTH', 'info', '동일 인증 중복 발생', iss);
    if (iss.code === 'TIME_REVERSAL')
      push('TIME_REVERSAL', 'critical', '시간 역전: 퇴근이 출근보다 빠름', iss);
  }

  if (events.length > 0 && !hasSchedule && !onLeave)
    push('NO_SCHEDULE_ATTENDANCE', 'warning', '스케줄 없는 날 출근 기록', {});

  if (events.length > 0 && onLeave)
    push('LEAVE_DAY_ATTENDANCE', 'warning', '휴가/부재일에 출입 기록', {});

  if (siteRadiusM != null) {
    for (const e of events) {
      if (e.distance_m != null && e.distance_m > siteRadiusM)
        push('LOCATION_MISMATCH', 'critical', '현장 인증 반경을 벗어난 위치', {
          distance_m: e.distance_m,
          radius_m: siteRadiusM,
          at: e.event_time,
        });
    }
  }

  // 동일 기기 다중 인증(부정 인증 의심) — 같은 device_id 가 여러 직원에 쓰였는지는
  // 상위 레벨에서 교차검증; 여기서는 출입/근태 위치 불일치만 다룬다.
  return out;
}
