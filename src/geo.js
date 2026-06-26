// Haversine 거리 계산 (현장 좌표와 출퇴근 위치 검증용)
const R = 6371000; // 지구 반경(m)

const toRad = (d) => (d * Math.PI) / 180;

/** 두 좌표 사이 거리(미터) */
export function distanceMeters(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

/** 반경 내 여부 */
export function withinRadius(lat1, lon1, lat2, lon2, radiusM) {
  return distanceMeters(lat1, lon1, lat2, lon2) <= radiusM;
}
