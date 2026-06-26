// 근로시간 계산 유틸 (룰 엔진 입력)

/** 'YYYY-MM-DD' 의 ISO 주(월요일 시작) 키 반환 */
export function isoWeekKey(dateStr) {
  const d = new Date(dateStr + 'T00:00:00Z');
  const day = (d.getUTCDay() + 6) % 7; // 월=0
  d.setUTCDate(d.getUTCDate() - day);
  return d.toISOString().slice(0, 10);
}

/** 두 ISO datetime 사이 분(minute) */
export function minutesBetween(a, b) {
  return Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000);
}

/**
 * 야간근로(분) 계산: [in, out] 구간 중 야간(기본 22:00~06:00)에 속한 시간.
 * night_start/night_end 는 'HH:MM'.
 */
export function nightMinutes(inIso, outIso, nightStart = '22:00', nightEnd = '06:00') {
  const start = new Date(inIso);
  const end = new Date(outIso);
  if (end <= start) return 0;
  const [ns, nsm] = nightStart.split(':').map(Number);
  const [ne, nem] = nightEnd.split(':').map(Number);
  let total = 0;
  // 분 단위 스캔(최대 ~24h 구간이므로 충분히 빠름)
  for (let t = start.getTime(); t < end.getTime(); t += 60000) {
    const d = new Date(t);
    const mins = d.getHours() * 60 + d.getMinutes();
    const nStart = ns * 60 + nsm;
    const nEnd = ne * 60 + nem;
    const isNight =
      nStart < nEnd ? mins >= nStart && mins < nEnd : mins >= nStart || mins < nEnd;
    if (isNight) total++;
  }
  return total;
}

/** 0~6 (일~토) → true 면 휴일(주말) */
export function isWeekend(dateStr) {
  const day = new Date(dateStr + 'T00:00:00Z').getUTCDay();
  return day === 0 || day === 6;
}
